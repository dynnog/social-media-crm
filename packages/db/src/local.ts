import { mkdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { migrationsFolder, type DatabaseConnection } from './client.js';
import * as schema from './schema.js';

/**
 * Opens (creating if needed) an up-to-date database that needs no server.
 * With a directory the data survives restarts; without one it lives in memory.
 * Only one process may use a directory at a time.
 */
export async function openLocalDatabase(dataDir?: string): Promise<DatabaseConnection> {
  if (dataDir) await mkdir(dataDir, { recursive: true });
  const pglite = new PGlite(dataDir);
  try {
    const db = drizzle(pglite, { schema });
    await migrate(db, { migrationsFolder });
    return { db, close: () => pglite.close() };
  } catch (error) {
    await pglite.close();
    throw error;
  }
}
