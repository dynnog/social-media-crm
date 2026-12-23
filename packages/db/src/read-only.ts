import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { max } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { bigint, pgSchema } from 'drizzle-orm/pg-core';
import {
  createDatabase,
  migrationsFolder,
  type CrmDatabase,
  type DatabaseConnection,
} from './client.js';
import { connectPglite } from './local.js';

export type DatabaseTarget =
  | { kind: 'postgres'; url: string }
  | { kind: 'pglite'; dataDir: string };

/** The database is missing or out of date. Shown to the user as it is. */
export class DatabaseNotReadyError extends Error {
  override readonly name = 'DatabaseNotReadyError';
}

/** Drizzle's own record of the migrations it applied. */
const appliedMigrations = pgSchema('drizzle').table('__drizzle_migrations', {
  createdAt: bigint('created_at', { mode: 'number' }),
});

/** Whether Postgres said that a table or its schema does not exist. */
function isMissingTable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && (current.code === '42P01' || current.code === '3F000')) return true;
  }
  return false;
}

async function isUpToDate(db: CrmDatabase): Promise<boolean> {
  const newest = readMigrationFiles({ migrationsFolder }).at(-1)?.folderMillis ?? 0;
  try {
    const [row] = await db.select({ latest: max(appliedMigrations.createdAt) }).from(appliedMigrations);
    return (row?.latest ?? 0) >= newest;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

/**
 * Opens an existing database in which Postgres itself refuses every change. Never creates
 * or migrates one: rejects with `DatabaseNotReadyError` instead, or with
 * `DatabaseInUseError` if another process is using the PGlite directory.
 */
export async function openReadOnlyDatabase(target: DatabaseTarget): Promise<DatabaseConnection> {
  const isPglite = target.kind === 'pglite';
  if (isPglite && !existsSync(join(target.dataDir, 'PG_VERSION'))) {
    throw new DatabaseNotReadyError(
      `There is no database in ${target.dataDir} yet. Run \`pnpm dev\` once to create it.`,
    );
  }
  const connection = isPglite
    ? await connectPglite(target.dataDir, async (pglite) => {
        await pglite.exec('SET default_transaction_read_only = on');
      })
    : createDatabase(target.url, { readOnly: true });
  try {
    if (await isUpToDate(connection.db)) return connection;
    const command = isPglite ? 'pnpm dev` once' : 'pnpm db:migrate`';
    throw new DatabaseNotReadyError(`The database is out of date. Run \`${command} to update it.`);
  } catch (error) {
    await connection.close();
    throw error;
  }
}
