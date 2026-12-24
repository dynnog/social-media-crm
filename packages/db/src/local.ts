import { mkdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { migrationsFolder, type DatabaseConnection } from './client.js';
import { lockDataDir } from './data-dir-lock.js';
import { defineTables, LOCAL_SCHEMA } from './schema.js';

const schema = defineTables(LOCAL_SCHEMA);

/**
 * Opens PGlite and runs `prepare` before anyone else gets it. If either fails, everything
 * is closed again.
 */
export async function connectPglite(
  dataDir: string | undefined,
  prepare: (pglite: PGlite) => Promise<void>,
): Promise<DatabaseConnection> {
  const unlock = dataDir ? lockDataDir(dataDir) : () => {};
  let opened: PGlite | undefined;
  const close = async () => {
    try {
      await opened?.close();
    } finally {
      unlock();
    }
  };
  try {
    const pglite = (opened = new PGlite(dataDir));
    await prepare(pglite);
    return { db: drizzle(pglite, { schema }), close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Opens (creating if needed) an up-to-date database that needs no server.
 * With a directory the data survives restarts; without one it lives in memory.
 * Rejects with `DatabaseInUseError` if another process is using the directory.
 */
export async function openLocalDatabase(dataDir?: string): Promise<DatabaseConnection> {
  if (dataDir) await mkdir(dataDir, { recursive: true });
  return connectPglite(dataDir, (pglite) => migrate(drizzle(pglite), { migrationsFolder }));
}
