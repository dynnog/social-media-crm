import { defineConfig } from 'drizzle-kit';

/** Only for `generate`, which needs no database. `src/migrate.ts` applies the migrations. */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  strict: true,
});
