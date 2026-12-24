/** The way to a Postgres server that other apps use too: the real driver, against PGlite. */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { isOwnDatabaseSchema } from '@social-crm/core';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  countRows,
  createDatabase,
  createRepositories,
  isUpToDate,
  migratePostgres,
  migrationsFolder,
  openReadOnlyDatabase,
  retargetMigrations,
  SEED_USER_ID,
  seedDatabase,
  type CrmDatabase,
} from '../src/index.js';
import { fillFor, readAs } from './support/exercise.js';

/** As in a Supabase project with another app in it, whose tables have the same names as ours. */
const OTHER_APP = `
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  insert into auth.users values ('00000000-0000-4000-8000-00000000000a', 'ana@example.com');
  create type public.platform as enum ('web', 'mobile');
  create table public.users (id uuid primary key references auth.users (id), plan text not null);
  insert into public.users select id, 'lens-pro' from auth.users;
  create table public.unified_posts (id int primary key, body text);
  insert into public.unified_posts values (1, 'Belongs to the other app');
  create function public.on_new_user() returns trigger language plpgsql as
    $$ begin insert into public.users values (new.id, 'lens-free'); return new; end $$;
  create trigger on_new_user after insert on auth.users
    for each row execute function public.on_new_user();
  alter table public.users enable row level security;
  create policy own on public.users using (plan <> '');
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key);
  insert into supabase_migrations.schema_migrations values ('20260101000000');
`;

/** Every object outside of our schema, and every row in the tables of the others. */
async function snapshot(pglite: PGlite, ours: string): Promise<unknown> {
  const { rows: objects } = await pglite.query(
    `select n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relhastriggers,
       (select json_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) order by a.attnum)
        from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ($1, 'pg_catalog', 'information_schema', 'pg_toast')
     order by 1, 2`,
    [ours],
  );
  const { rows: types } = await pglite.query(
    `select n.nspname, t.typname, e.enumlabel from pg_type t
     join pg_namespace n on n.oid = t.typnamespace join pg_enum e on e.enumtypid = t.oid
     where n.nspname <> $1 order by 1, 2, e.enumsortorder`,
    [ours],
  );
  const { rows: rest } = await pglite.query(
    `select 'function' as kind, n.nspname, p.proname as name from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'auth')
     union all select 'trigger', c.relname::text, t.tgname from pg_trigger t
       join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname <> $1
     union all select 'policy', schemaname, policyname from pg_policies
     union all select 'schema', nspname, '' from pg_namespace where nspname <> $1
     order by 1, 2, 3`,
    [ours],
  );
  const data = await Promise.all(
    ['auth.users', 'public.users', 'public.unified_posts', 'supabase_migrations.schema_migrations'].map(
      async (table) => (await pglite.query(`select * from ${table} order by 1`)).rows,
    ),
  );
  return { objects, types, rest, data };
}

describe('next to another app in the same database', () => {
  const pglite = new PGlite();
  const server = new PGLiteSocketServer({ db: pglite, host: '127.0.0.1', port: 0 });
  let url = '';
  let before: unknown;

  beforeAll(async () => {
    await pglite.exec(OTHER_APP);
    await server.start();
    url = `postgres://postgres@${server.getServerConn()}/postgres`;
    before = await snapshot(pglite, 'social_crm');
  });
  afterAll(async () => {
    await server.stop();
    await pglite.close();
  });

  /** PGlite has only one connection to give. */
  async function withDatabase<T>(run: (db: CrmDatabase) => Promise<T>): Promise<T> {
    const { db, close } = createDatabase(url, { maxConnections: 1 });
    try {
      return await run(db);
    } finally {
      await close();
    }
  }

  const openReadOnly = () =>
    openReadOnlyDatabase({ kind: 'postgres', url, schemaName: 'social_crm' });
  /** What a real server does itself when a connection asks for it. */
  const setReadOnly = (value: 'on' | 'off') =>
    pglite.exec(`set default_transaction_read_only = ${value}`);

  it('says that it is not ready before it was migrated', async () => {
    expect(await withDatabase(isUpToDate)).toBe(false);
    await setReadOnly('on');
    await expect(openReadOnly()).rejects.toThrow(/Run `pnpm db:migrate`/);
    await setReadOnly('off');
  });

  it('creates everything in its own schema, once', async () => {
    const all = readMigrationFiles({ migrationsFolder }).length;
    expect(await migratePostgres(url)).toBe(all);
    expect(await migratePostgres(url)).toBe(0);
    expect(await withDatabase(isUpToDate)).toBe(true);
    const { rows } = await pglite.query<{ kind: string; total: number; open: number }>(
      `select relkind::text as kind, count(*)::int as total,
         (count(*) filter (where not relrowsecurity))::int as open
       from pg_class where relnamespace = 'social_crm'::regnamespace and relkind = 'r' group by 1`,
    );
    // The 17 tables, and Drizzle's record of its migrations.
    expect(rows).toEqual([{ kind: 'r', total: 18, open: 0 }]);
    expect(await snapshot(pglite, 'social_crm')).toEqual(before);
  });

  it('has the same tables as a local database', async () => {
    const local = new PGlite();
    for (const { sql } of readMigrationFiles({ migrationsFolder })) {
      for (const statement of sql) await local.exec(statement);
    }
    const describeTables = async (database: PGlite, schemaName: string) =>
      (
        await database.query(
          `select c.relname, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
             replace(pg_get_expr(d.adbin, d.adrelid), $1 || '.', '') as fallback
           from pg_attribute a join pg_class c on c.oid = a.attrelid
           left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
           where c.relnamespace = $1::regnamespace and c.relkind in ('r', 'i') and a.attnum > 0
             and c.relname not like '\\_\\_drizzle%'
           order by 1, a.attnum`,
          [schemaName],
        )
      ).rows.map((row) => JSON.stringify(row).replaceAll(`${schemaName}.`, ''));
    const constraints = async (database: PGlite, schemaName: string) =>
      (
        await database.query<{ name: string; definition: string }>(
          `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
           where connamespace = $1::regnamespace and conname not like '\\_\\_drizzle%' order by 1`,
          [schemaName],
        )
      ).rows.map(({ name, definition }) => `${name}: ${definition.replaceAll(`${schemaName}.`, '')}`);
    expect(await describeTables(pglite, 'social_crm')).toEqual(await describeTables(local, 'public'));
    expect(await constraints(pglite, 'social_crm')).toEqual(await constraints(local, 'public'));
    await local.close();
  });

  it('does all of its work there', async () => {
    await withDatabase(async (db) => {
      await seedDatabase(db);
      await seedDatabase(db);
      expect(Object.values(await countRows(db)).every((count) => count > 0)).toBe(true);
      const repositories = createRepositories(db);
      const query = { userId: SEED_USER_ID, limit: 2 };
      const first = await repositories.posts.listFeed({ ...query, after: null });
      const last = first.at(-1);
      if (!last) throw new Error('Seed produced no posts');
      const second = await repositories.posts.listFeed({
        ...query,
        after: { timestamp: last.publishedAt, id: last.id },
      });
      expect(second).toHaveLength(2);
      expect(second.some((post) => first.some((seen) => seen.id === post.id))).toBe(false);

      // Somebody whom the other app already knows signs in here for the first time.
      const ana = await fillFor(repositories, '00000000-0000-4000-8000-00000000000a');
      const seen = await readAs(repositories, ana.userId, ana);
      expect(seen.feedPost).toMatchObject({ commentCount: 1, unansweredCount: 1 });
      expect(seen.subscriptions).toHaveLength(1);
      await repositories.contacts.delete(ana.userId, ana.contact.id);
    });
    expect(await snapshot(pglite, 'social_crm')).toEqual(before);
  });

  it('can be opened read-only, but only if the connection really stays so', async () => {
    // Like some poolers, this server ignores the setting that the connection asks for.
    await expect(openReadOnly()).rejects.toThrow(/does not stay read-only.*DATABASE_DIRECT_URL/);
    await setReadOnly('on');
    const { db, close } = await openReadOnly();
    await expect(seedDatabase(db)).rejects.toMatchObject({ cause: { code: '25006' } });
    await close();
    await setReadOnly('off');
  });
});

describe('the schema', () => {
  it('can be any but those of others', () => {
    for (const name of ['social_crm', 'social_crm_test', 'crm2']) {
      expect(isOwnDatabaseSchema(name)).toBe(true);
    }
    for (const name of [
      ...['public', 'auth', 'storage', 'realtime', 'extensions', 'graphql_public', 'vault'],
      ...['graphql', 'graphql_v2', 'pgsodium', 'pgsodium_masks', 'supabase_functions'],
      ...['supabase_migrations', 'pg_catalog', 'information_schema', 'drizzle', '_analytics'],
      ...['', 'Public', 'a b', 'a"b', 'a.b', '1a', 'x'.repeat(64)],
    ]) {
      expect(isOwnDatabaseSchema(name), name).toBe(false);
      expect(() => createDatabase('postgres://localhost/x', { schemaName: name })).toThrow(/cannot be/);
    }
  });

  it('is the only one that any migration can reach', async () => {
    await expect(migratePostgres('postgres://localhost/x', 'public')).rejects.toThrow(/cannot be/);
    const migrations = readMigrationFiles({ migrationsFolder });
    for (const { sql } of retargetMigrations(migrations, 'social_crm')) {
      expect(sql[0]).toBe('set local search_path to "social_crm"');
      expect(sql.join('\n')).not.toMatch(/public|auth\b(?!_)/);
    }
    const make = (statement: string) => [{ ...migrations[0]!, sql: [statement] }];
    for (const statement of [
      'update storage.objects set name = null',
      'create policy p on "storage"."objects" using (true)',
      'alter publication p add table realtime.messages',
      'select secret from vault.secrets',
      'select extensions.gen_random_uuid()',
      "select supabase_functions.http_request('x')",
      'delete from supabase_migrations.schema_migrations',
      'select pgsodium.crypto_auth()',
      'select graphql_public.graphql()',
      'delete from pg_catalog.pg_class',
      'select * from information_schema.tables',
      'select * from _realtime.tenants',
      // In other ways that Postgres understands.
      'drop table postgres.storage.objects',
      'drop table STORAGE /* */ . -- x\n objects',
      'drop table U&"\\0061uth".users',
      "select 'auth.users'::regclass",
      'drop schema storage cascade',
      'alter table users set schema public',
      'grant select on all tables in schema auth to anon',
      'set search_path to public',
      "select set_config('search_path', 'auth', true)",
      'alter table auth.users add column x int',
      'create trigger t after insert on "auth"."users" execute function f()',
      'drop table public.users',
      'drop table PUBLIC . users',
    ]) {
      expect(() => retargetMigrations(make(statement), 'social_crm'), statement).toThrow(/another app/);
    }
    for (const statement of [
      'update "public"."users" set "id" = "users"."id" where users.id is not null',
      'create table "schema_notes" ("schema" text, "price" numeric default 1.5)',
      'insert into users (id) values (1) on conflict (id) do update set id = excluded.id',
    ]) {
      const [migration] = retargetMigrations(make(statement), 'social_crm');
      expect(migration?.sql[1]).toBe(statement.replace('"public"', '"social_crm"'));
    }
  });
});
