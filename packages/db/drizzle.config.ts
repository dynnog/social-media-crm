import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

const envFile = '../../.env';
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  // Only `migrate` connects; `generate` works without a database.
  dbCredentials: { url: process.env['DATABASE_URL'] ?? '' },
  strict: true,
});
