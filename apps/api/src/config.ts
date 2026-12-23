import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADAPTER_MODES,
  createTokenVault,
  type OAuthClientConfig,
  type OAuthProviderName,
  type TokenVault,
} from '@social-crm/core';
import { z } from 'zod';
import { DEFAULT_X_READ_LIMITS } from './index.js';
import type { ReadLimits } from './services/sync.service.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

// `KEY=` in an .env file means "not set", not "set to an empty string".
const optional = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();

const portSchema = z.string().transform(Number).pipe(z.int().min(1).max(65_535));

const countSchema = (fallback: number) =>
  optional
    .transform((value) => Number(value ?? fallback))
    .pipe(z.int('must be a whole number').nonnegative());

const webUrl = z.url({ protocol: /^https?$/, error: 'must be an http or https URL' });

/** As browsers send it in the `Origin` header: no path and no trailing slash. */
const originSchema = z
  .string()
  .trim()
  .pipe(webUrl)
  .transform((url) => new URL(url).origin);

const envSchema = z.object({
  DATABASE_URL: optional,
  USE_PGLITE: optional,
  PGLITE_DATA_DIR: optional,
  API_PORT: optional.transform((port) => port ?? '4000').pipe(portSchema),
  WEB_ORIGINS: optional
    .transform((origins) => (origins ?? 'http://localhost:3000,http://127.0.0.1:3000').split(','))
    .pipe(z.array(originSchema)),
  ADAPTER_MODE: optional.pipe(z.enum(ADAPTER_MODES).default('mock')),
  TOKEN_ENCRYPTION_KEY: optional,
  META_APP_ID: optional,
  META_APP_SECRET: optional,
  META_REDIRECT_URI: optional.pipe(webUrl.optional()),
  THREADS_APP_ID: optional,
  THREADS_APP_SECRET: optional,
  THREADS_REDIRECT_URI: optional.pipe(webUrl.optional()),
  X_CLIENT_ID: optional,
  X_CLIENT_SECRET: optional,
  X_REDIRECT_URI: optional.pipe(webUrl.optional()),
  X_MAX_READS_PER_SYNC: countSchema(DEFAULT_X_READ_LIMITS.perSync),
  X_MAX_READS_PER_DAY: countSchema(DEFAULT_X_READ_LIMITS.perDay),
});
type Env = z.output<typeof envSchema>;

/** Names the setting and the problem, never the value. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export type PlatformConfig =
  | { mode: 'mock' }
  | {
      mode: 'live';
      vault: TokenVault;
      /** Logins with app credentials. */
      oauth: Partial<Record<OAuthProviderName, OAuthClientConfig>>;
    };

export interface Config {
  port: number;
  allowedOrigins: string[];
  database: { kind: 'postgres'; url: string } | { kind: 'pglite'; dataDir: string };
  platforms: PlatformConfig;
  xReadLimits: ReadLimits;
}

function readPlatforms(env: Env): PlatformConfig {
  if (env.ADAPTER_MODE === 'mock') return { mode: 'mock' };
  if (!env.TOKEN_ENCRYPTION_KEY) {
    throw new ConfigError(
      'ADAPTER_MODE=live needs TOKEN_ENCRYPTION_KEY, because access tokens are only stored encrypted. ' +
        'Create one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
    );
  }

  const client = (
    name: string,
    id: string | undefined,
    secret: string | undefined,
    redirectUri: string,
  ): OAuthClientConfig | undefined => {
    if (!id && !secret) return undefined;
    if (!id || !secret) throw new ConfigError(`Set both the ID and the secret for ${name}, or neither`);
    return { clientId: id, clientSecret: secret, redirectUri };
  };
  const callback = (host: string, name: OAuthProviderName) =>
    `http://${host}:${env.API_PORT}/api/oauth/${name}/callback`;
  const meta = client(
    'META_APP',
    env.META_APP_ID,
    env.META_APP_SECRET,
    env.META_REDIRECT_URI ?? callback('localhost', 'meta'),
  );
  const threads = client(
    'THREADS_APP',
    env.THREADS_APP_ID,
    env.THREADS_APP_SECRET,
    env.THREADS_REDIRECT_URI ?? callback('localhost', 'threads'),
  );
  if (env.X_CLIENT_SECRET && !env.X_CLIENT_ID) {
    throw new ConfigError('X_CLIENT_SECRET is set without X_CLIENT_ID');
  }
  // X does not accept `localhost` as a callback, only the address.
  const x = env.X_CLIENT_ID && {
    clientId: env.X_CLIENT_ID,
    clientSecret: env.X_CLIENT_SECRET ?? null,
    redirectUri: env.X_REDIRECT_URI ?? callback('127.0.0.1', 'x'),
  };
  return {
    mode: 'live',
    vault: createTokenVault(env.TOKEN_ENCRYPTION_KEY),
    oauth: { ...(meta && { meta }), ...(threads && { threads }), ...(x && { x }) },
  };
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) throw new ConfigError(z.prettifyError(result.error));
  const parsed = result.data;
  // Demo and real data never share a database.
  const defaultDataDir = parsed.ADAPTER_MODE === 'live' ? '.data/pglite-live' : '.data/pglite';
  const usePglite = parsed.USE_PGLITE === 'true' || !parsed.DATABASE_URL;
  return {
    port: parsed.API_PORT,
    allowedOrigins: parsed.WEB_ORIGINS,
    database:
      usePglite || !parsed.DATABASE_URL
        ? { kind: 'pglite', dataDir: resolve(repoRoot, parsed.PGLITE_DATA_DIR ?? defaultDataDir) }
        : { kind: 'postgres', url: parsed.DATABASE_URL },
    platforms: readPlatforms(parsed),
    xReadLimits: { perSync: parsed.X_MAX_READS_PER_SYNC, perDay: parsed.X_MAX_READS_PER_DAY },
  };
}
