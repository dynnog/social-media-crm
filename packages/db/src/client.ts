import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

/** Any Drizzle Postgres database with this schema, whichever driver is underneath. */
export type CrmDatabase = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DatabaseConnection {
  db: CrmDatabase;
  close(): Promise<void>;
}

export function createDatabase(
  url: string,
  options: { maxConnections?: number; readOnly?: boolean } = {},
): DatabaseConnection {
  const client = postgres(url, {
    max: options.maxConnections ?? 10,
    ...(options.readOnly && { connection: { default_transaction_read_only: true } }),
  });
  return { db: drizzle(client, { schema }), close: () => client.end({ timeout: 5 }) };
}

/** Same relative location from `src/` and from the compiled `dist/`. */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
