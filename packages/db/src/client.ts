import { fileURLToPath } from 'node:url';
import { DEFAULT_DATABASE_SCHEMA, isOwnDatabaseSchema } from '@social-crm/core';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { defineTables, type Tables } from './schema.js';

/** Any Drizzle Postgres database with these tables, whichever driver is underneath. */
export type CrmDatabase = PgDatabase<PgQueryResultHKT, Tables>;

/** The tables of a database, which are in another schema on Postgres than in PGlite. */
export const tablesOf = (db: Pick<CrmDatabase, '_'>): Tables => db._.fullSchema;

export interface DatabaseConnection {
  db: CrmDatabase;
  close(): Promise<void>;
}

/** Throws unless the schema can only be this app's. Others must never be touched. */
export function assertOwnSchema(schemaName: string): string {
  if (!isOwnDatabaseSchema(schemaName)) {
    throw new Error(`"${schemaName}" cannot be the schema of this app`);
  }
  return schemaName;
}

export function connectPostgres(url: string, options: postgres.Options<{}> = {}): postgres.Sql {
  return postgres(url, {
    // Poolers such as Supabase's hand every transaction to another connection, which does not
    // know the statements that were prepared on the one before.
    prepare: false,
    // Nothing here is worth a line on stdout, which belongs to the protocol in the MCP server.
    onnotice: () => {},
    ...options,
  });
}

export function createDatabase(
  url: string,
  options: { schemaName?: string; maxConnections?: number; readOnly?: boolean } = {},
): DatabaseConnection {
  const schema = defineTables(assertOwnSchema(options.schemaName ?? DEFAULT_DATABASE_SCHEMA));
  const client = connectPostgres(url, {
    max: options.maxConnections ?? 10,
    ...(options.readOnly && { connection: { default_transaction_read_only: true } }),
  });
  return { db: drizzle(client, { schema }), close: () => client.end({ timeout: 5 }) };
}

/** Same relative location from `src/` and from the compiled `dist/`. */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
