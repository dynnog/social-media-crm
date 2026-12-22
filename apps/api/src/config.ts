import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

// `KEY=` in an .env file means "not set", not "set to an empty string".
const optional = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();

const portSchema = z.string().transform(Number).pipe(z.int().min(1).max(65_535));

const envSchema = z.object({
  DATABASE_URL: optional,
  USE_PGLITE: optional,
  PGLITE_DATA_DIR: optional,
  API_PORT: optional.transform((port) => port ?? '4000').pipe(portSchema),
  WEB_ORIGINS: optional,
});

export interface Config {
  port: number;
  allowedOrigins: string[];
  database: { kind: 'postgres'; url: string } | { kind: 'pglite'; dataDir: string };
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.parse(env);
  const usePglite = parsed.USE_PGLITE === 'true' || !parsed.DATABASE_URL;
  return {
    port: parsed.API_PORT,
    allowedOrigins: (parsed.WEB_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
      .split(',')
      .map((origin) => origin.trim()),
    database:
      usePglite || !parsed.DATABASE_URL
        ? { kind: 'pglite', dataDir: resolve(repoRoot, parsed.PGLITE_DATA_DIR ?? '.data/pglite') }
        : { kind: 'postgres', url: parsed.DATABASE_URL },
  };
}
