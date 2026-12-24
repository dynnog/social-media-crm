/** Brings a Postgres database up to date. PGlite does that by itself, in `local.ts`. */
import { pathToFileURL } from 'node:url';
import { DEFAULT_DATABASE_SCHEMA, isOwnDatabaseSchema, redactSecrets } from '@social-crm/core';
import { max } from 'drizzle-orm';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import { bigint, getTableConfig, pgSchema } from 'drizzle-orm/pg-core';
import {
  assertOwnSchema,
  connectPostgres,
  migrationsFolder,
  tablesOf,
  type CrmDatabase,
} from './client.js';
import { LOCAL_SCHEMA } from './schema.js';

export const MIGRATIONS_TABLE = '__drizzle_migrations';
/** Where Drizzle keeps its record in PGlite. On Postgres it is next to the tables. */
export const LOCAL_MIGRATIONS_SCHEMA = 'drizzle';

/** Every name with a dot after it: that of a schema, or of one of our own tables. */
const QUALIFIER =
  /(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_$]*))(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*\./gu;
/** Other ways to get to a schema, as in `drop schema x` or `set search_path to x`. */
const SCHEMA_CHOICE = /(?<!")\b(?:schema|search_path)\b(?!")/i;

/** By the rule for `DB_SCHEMA`, so that there is only one list of what belongs to others. */
function assertStaysInSchema(statement: string): void {
  for (const [, quoted, plain = ''] of statement.matchAll(QUALIFIER)) {
    // Postgres reads names without quotes as lowercase.
    if (!isOwnDatabaseSchema(quoted ?? plain.toLowerCase())) {
      throw new Error('A migration names a schema that belongs to another app');
    }
  }
  if (SCHEMA_CHOICE.test(statement)) {
    throw new Error('A migration chooses a schema, which could belong to another app');
  }
}

/**
 * The migrations as they have to run in another schema than `public`. The files name it for
 * types and foreign keys, and leave it out elsewhere, where the search path decides. They stay
 * as they are, because local databases have already applied them.
 */
export function retargetMigrations(
  migrations: readonly MigrationMeta[],
  schemaName: string,
): MigrationMeta[] {
  const target = `"${assertOwnSchema(schemaName)}"`;
  return migrations.map((migration) => ({
    ...migration,
    sql: [
      // Nothing else is in the path, so a name can neither mean nor end up in `public`.
      `set local search_path to ${target}`,
      ...migration.sql.map((statement) => {
        const moved = statement.replaceAll(`"${LOCAL_SCHEMA}".`, `${target}.`);
        assertStaysInSchema(moved);
        return moved;
      }),
    ],
  }));
}

/**
 * Applies what is missing, all or nothing, and only inside `schemaName`. Returns how many
 * migrations that were. Two at once wait for each other.
 */
export async function migratePostgres(
  url: string,
  schemaName: string = DEFAULT_DATABASE_SCHEMA,
): Promise<number> {
  const migrations = retargetMigrations(readMigrationFiles({ migrationsFolder }), schemaName);
  const client = connectPostgres(url, { max: 1 });
  try {
    return await client.begin(async (tx) => {
      const table = tx`${tx(schemaName)}.${tx(MIGRATIONS_TABLE)}`;
      await tx`select pg_advisory_xact_lock(hashtext(${`${schemaName}.${MIGRATIONS_TABLE}`}))`;
      await tx`create schema if not exists ${tx(schemaName)}`;
      await tx`
        create table if not exists ${table}
          (id serial primary key, hash text not null, created_at bigint)`;
      await tx`alter table ${table} enable row level security`;
      const [last] = await tx<{ created_at: string }[]>`
        select created_at from ${table} order by created_at desc limit 1`;
      const missing = migrations.filter(
        ({ folderMillis }) => !last || Number(last.created_at) < folderMillis,
      );
      for (const { sql: statements, hash, folderMillis } of missing) {
        for (const statement of statements) await tx.unsafe(statement);
        await tx`insert into ${table} (hash, created_at) values (${hash}, ${folderMillis})`;
      }
      return missing.length;
    });
  } finally {
    await client.end({ timeout: 5 });
  }
}

/** Whether Postgres said that a table or its schema does not exist. */
function isMissingTable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && (current.code === '42P01' || current.code === '3F000')) return true;
  }
  return false;
}

/** Whether every migration was applied. */
export async function isUpToDate(db: CrmDatabase): Promise<boolean> {
  const { schema: schemaName } = getTableConfig(tablesOf(db).users);
  const applied = pgSchema(schemaName ?? LOCAL_MIGRATIONS_SCHEMA).table(MIGRATIONS_TABLE, {
    createdAt: bigint('created_at', { mode: 'number' }),
  });
  const newest = readMigrationFiles({ migrationsFolder }).at(-1)?.folderMillis ?? 0;
  try {
    const [row] = await db.select({ latest: max(applied.createdAt) }).from(applied);
    return (row?.latest ?? 0) >= newest;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

async function main(): Promise<void> {
  // Poolers can cut a migration short, so there can be another address for this.
  const url = process.env['DATABASE_DIRECT_URL'] || process.env['DATABASE_URL'];
  if (!url) throw new Error('Neither DATABASE_DIRECT_URL nor DATABASE_URL is set. See .env.example.');
  const schemaName = process.env['DB_SCHEMA'] || DEFAULT_DATABASE_SCHEMA;
  const { hostname, port, pathname } = new URL(url);
  console.log(`Migrating "${schemaName}" on ${hostname}:${port || 5432}${pathname} …`);
  const count = await migratePostgres(url, schemaName);
  console.log(count === 0 ? 'Already up to date.' : `Done. Applied ${count} migrations.`);
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
  await main().catch((error: unknown) => {
    console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}
