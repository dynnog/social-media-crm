/** From a database as the version before left it, with everything in it. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { expect, it } from 'vitest';
import {
  createRepositories,
  migrationsFolder,
  openLocalDatabase,
  SEED_USER_ID,
  seedDatabase,
} from '../src/index.js';
import { fillFor } from './support/exercise.js';

/** The first that this is about. Every migration from here on has to pass. */
const NEW = 7;

interface Journal {
  entries: { idx: number; tag: string }[];
}
const journal = JSON.parse(readFileSync(join(migrationsFolder, 'meta/_journal.json'), 'utf8')) as Journal;

/** Every row as text, in the columns that `shape` has. */
async function readAll(database: PGlite, shape: Map<string, string[]>) {
  const result: Record<string, string[]> = {};
  for (const [table, columns] of shape) {
    const list = columns.map((name) => `"${name}"::text as "${name}"`).join(', ');
    const { rows } = await database.query(`select ${list} from "${table}"`);
    result[table] = rows.map((row) => JSON.stringify(row)).sort();
  }
  return result;
}
async function readShape(database: PGlite): Promise<Map<string, string[]>> {
  const { rows } = await database.query<{ table: string; columns: string[] }>(
    `select table_name as "table", array_agg(column_name::text order by ordinal_position) as columns
     from information_schema.columns where table_schema = 'public' group by 1 order by 1`,
  );
  return new Map(rows.map(({ table, columns }) => [table, columns]));
}

it('keeps every row of a database from before, and only adds to it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'migration-'));
  try {
    const before = join(folder, 'drizzle');
    cpSync(migrationsFolder, before, { recursive: true });
    const old = { ...journal, entries: journal.entries.filter(({ idx }) => idx < NEW) };
    writeFileSync(join(before, 'meta/_journal.json'), JSON.stringify(old));

    // The code can only fill a database of today, so the rows are carried over from one.
    const today = await openLocalDatabase(join(folder, 'today'));
    await seedDatabase(today.db);
    await fillFor(createRepositories(today.db), '00000000-0000-4000-8000-00000000000a');
    await today.close();
    const source = new PGlite(join(folder, 'today'));

    const dataDir = join(folder, 'pglite');
    const database = new PGlite(dataDir);
    await migrate(drizzle(database), { migrationsFolder: before });
    const shape = await readShape(database);
    // Nothing is checked while these go in, because their order does not matter here.
    await database.exec('set session_replication_role = replica');
    for (const [table, columns] of shape) {
      const list = columns.map((name) => `"${name}"`).join(', ');
      const { rows } = await source.query(`select row_to_json(t) as row from (select ${list} from "${table}") t`);
      await database.query(
        `insert into "${table}" (${list}) select ${list} from json_populate_recordset(null::"${table}", $1)`,
        [JSON.stringify(rows.map((item) => (item as { row: unknown }).row))],
      );
    }
    await source.close();
    const stored = await readAll(database, shape);
    // Otherwise this would show nothing.
    const empty = Object.entries(stored).filter(([, rows]) => rows.length === 0).map(([table]) => table);
    expect(empty).toEqual(['api_usage_ledger', 'platform_profile_cache']);
    await database.close();

    const { db, close } = await openLocalDatabase(dataDir);
    const feed = await createRepositories(db).posts.listFeed({ userId: SEED_USER_ID, after: null, limit: 5 });
    expect(feed).toHaveLength(5);
    // The one user of a personal installation gets no trial and no login.
    expect(await createRepositories(db).users.find(SEED_USER_ID)).toEqual({
      id: SEED_USER_ID,
      authUserId: null,
      trialEndsAt: null,
      customerId: null,
      mcpMetaConsent: null,
    });
    await close();

    const migrated = new PGlite(dataDir);
    expect(await readAll(migrated, shape)).toEqual(stored);
    await migrated.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('has nothing in a new migration that could lose something', () => {
  const added = journal.entries.filter(({ idx }) => idx >= NEW);
  expect(added.length).toBeGreaterThan(0);
  for (const { tag } of added) {
    const statements = readFileSync(join(migrationsFolder, `${tag}.sql`), 'utf8').split('--> statement-breakpoint');
    for (const statement of statements) {
      expect(statement.trim(), tag).toMatch(
        /^(?:CREATE (?:TABLE|(?:UNIQUE )?INDEX|TYPE)|ALTER TABLE "\w+" (?:ENABLE ROW LEVEL SECURITY|ADD (?:COLUMN|CONSTRAINT)))\b/,
      );
      const change = statement.replace(/ ON (?:DELETE|UPDATE) /g, ' ');
      expect(change, tag).not.toMatch(/\b(?:DROP|DELETE|TRUNCATE|UPDATE|RENAME|SET NOT NULL)\b/);
      // A column that must have a value could not be added to rows that are there.
      if (/ADD COLUMN/.test(statement) && !/DEFAULT/.test(statement)) {
        expect(statement, tag).not.toMatch(/NOT NULL/);
      }
    }
  }
});
