/** The Postgres schema of this app, in a database that it shares with others. */
export const DEFAULT_DATABASE_SCHEMA = 'social_crm';

/** Those of Postgres, of Supabase and of the other apps there. */
const FOREIGN =
  /^(?:public|auth|storage|realtime|_realtime|extensions|graphql.*|vault|pgsodium.*|pgbouncer|net|cron|supabase_.*|_.*|information_schema|drizzle|pg_.*)$/;

/** Whether this app may create and change everything in a schema of that name. */
export const isOwnDatabaseSchema = (name: string): boolean =>
  /^[a-z][a-z0-9_]{0,62}$/.test(name) && !FOREIGN.test(name);
