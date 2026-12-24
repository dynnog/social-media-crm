import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { createDatabase, type CrmDatabase, type DatabaseConnection } from './client.js';
import { connectPglite } from './local.js';
import { isUpToDate } from './migrate.js';

export type DatabaseTarget =
  | { kind: 'postgres'; url: string; schemaName: string }
  | { kind: 'pglite'; dataDir: string };

/** The database is missing or out of date. Shown to the user as it is. */
export class DatabaseNotReadyError extends Error {
  override readonly name = 'DatabaseNotReadyError';
}

/** Poolers can drop settings of a connection, and then nothing would stop a change. */
async function refusesChanges(db: CrmDatabase): Promise<boolean> {
  const rows: unknown = await db.execute(
    sql`select current_setting('transaction_read_only') as "value"`,
  );
  // One driver returns the rows, the other an object with them.
  return JSON.stringify(rows).includes('"value":"on"');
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
    : createDatabase(target.url, { schemaName: target.schemaName, readOnly: true });
  try {
    if (!(await refusesChanges(connection.db))) {
      throw new DatabaseNotReadyError(
        'This connection does not stay read-only, probably because of a pooler in transaction ' +
          'mode. Set DATABASE_DIRECT_URL to a direct or session connection.',
      );
    }
    if (await isUpToDate(connection.db)) return connection;
    const command = isPglite ? 'pnpm dev` once' : 'pnpm db:migrate`';
    throw new DatabaseNotReadyError(`The database is out of date. Run \`${command} to update it.`);
  } catch (error) {
    await connection.close();
    throw error;
  }
}
