import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADAPTER_MODES,
  AI_PROVIDER_NAMES,
  createTokenVault,
  MICROS_PER_CENT,
  toCents,
  type OAuthClientConfig,
  type OAuthProviderName,
  type TokenVault,
} from '@social-crm/core';
import { z } from 'zod';
import { CREATE_TOKEN, strongTokenSchema } from './access-token.js';
import {
  DEFAULT_BRIEFING_SCHEDULE,
  DEFAULT_QUOTAS,
  DEFAULT_WATCHLIST_WINDOW_DAYS,
  type Quotas,
} from './index.js';
import type { BriefingSchedule } from './services/briefing.service.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

export type RawEnv = Record<string, string | undefined>;

/** `KEY=` in an .env file means "not set", not "set to an empty string". */
export const optional = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();

export const portSchema = z.string().transform(Number).pipe(z.int().min(1).max(65_535));

const countSchema = (fallback: number) =>
  optional
    .transform((value) => Number(value ?? fallback))
    .pipe(z.int('must be a whole number').nonnegative().max(1_000_000));

/** In cents, so that nobody has to write fractions of a dollar. In micro-USD from here on. */
const spendSchema = (fallbackMicros: number) =>
  countSchema(toCents(fallbackMicros)).transform((cents) => cents * MICROS_PER_CENT);

const flagSchema = optional
  .pipe(z.enum(['true', 'false']).default('false'))
  .transform((value) => value === 'true');

const webUrl = z.url({ protocol: /^https?$/, error: 'must be an http or https URL' });

/** As browsers send it in the `Origin` header: no path and no trailing slash. */
const originSchema = z
  .string()
  .trim()
  .pipe(webUrl)
  .transform((url) => new URL(url).origin);

/** An address or name to listen on, without a port. */
const hostSchema = z
  .string()
  .toLowerCase()
  .refine((host) => isIP(host) > 0 || /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host), {
    error: 'must be an address or a name, without http:// or a port',
  });
/** Whether nobody but programs on this computer can connect to it. */
const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));

const LOCAL_TIME_ZONE = 'local';
const DEFAULT_X_PROFILE_CACHE_DAYS = 7;

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const databaseEnvSchema = z.object({
  DATABASE_URL: optional,
  USE_PGLITE: optional,
  PGLITE_DATA_DIR: optional,
  ADAPTER_MODE: optional.pipe(z.enum(ADAPTER_MODES).default('mock')),
});

const envSchema = databaseEnvSchema.extend({
  API_HOST: optional.pipe(hostSchema.default('localhost')),
  API_PORT: optional.transform((port) => port ?? '4000').pipe(portSchema),
  MOBILE_API_TOKEN: optional.pipe(strongTokenSchema().optional()),
  ALLOW_ANDROID_EMULATOR_HOST: flagSchema,
  WEB_ORIGINS: optional
    .transform((origins) => (origins ?? 'http://localhost:3000,http://127.0.0.1:3000').split(','))
    .pipe(z.array(originSchema)),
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
  /** Only here to say what replaced them. */
  X_MAX_READS_PER_SYNC: optional,
  X_MAX_READS_PER_DAY: optional,
  X_MAX_MONTHLY_SPEND_CENTS: spendSchema(DEFAULT_QUOTAS.xSpend.perMonth),
  X_MAX_SYNC_SPEND_CENTS: spendSchema(DEFAULT_QUOTAS.xSpend.perSync),
  X_MAX_WATCHLIST_ACCOUNTS: countSchema(DEFAULT_QUOTAS.xWatchlistAccounts),
  X_ALLOW_REPLY_LINKS: flagSchema,
  X_PROFILE_CACHE_DAYS: countSchema(DEFAULT_X_PROFILE_CACHE_DAYS),
  MAX_MANUAL_BRIEFINGS_PER_DAY: countSchema(DEFAULT_QUOTAS.manualBriefingsPerDay),
  MAX_AI_DRAFTS_PER_MONTH: countSchema(DEFAULT_QUOTAS.aiDraftsPerMonth),
  WATCHLIST_WINDOW_DAYS: optional
    .transform((value) => Number(value ?? DEFAULT_WATCHLIST_WINDOW_DAYS))
    .pipe(z.int('must be a whole number'))
    .transform((days) => Math.min(Math.max(days, 1), 30)),
  AI_PROVIDER: optional.pipe(z.enum(AI_PROVIDER_NAMES).default('mock')),
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: optional.pipe(z.string().default('claude-haiku-5-5')),
  ANTHROPIC_MAX_TOKENS: optional
    .transform((value) => Number(value ?? 4_096))
    .pipe(z.int('must be a whole number').min(256).max(64_000)),
  BRIEFING_SCHEDULE_ENABLED: flagSchema,
  BRIEFING_SCHEDULE_HOUR: optional
    .transform((value) => Number(value ?? DEFAULT_BRIEFING_SCHEDULE.hour))
    .pipe(z.int('must be a whole number').min(0).max(23)),
  BRIEFING_TIMEZONE: optional
    .pipe(
      z
        .string()
        .refine((name) => name === LOCAL_TIME_ZONE || isTimeZone(name), {
          error: 'must be "local" or a time zone such as Europe/Berlin',
        })
        .default(LOCAL_TIME_ZONE),
    )
    .transform((name) => (name === LOCAL_TIME_ZONE ? undefined : name)),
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

/** `isConfigured` says whether there is an API key, used or not. */
export type AiConfig = { isConfigured: boolean } & (
  | { provider: 'mock' }
  | { provider: 'anthropic'; apiKey: string; model: string; maxTokens: number }
);

export type DatabaseTarget =
  | { kind: 'postgres'; url: string }
  | { kind: 'pglite'; dataDir: string };

export interface Config {
  /** Where the API listens. Only on this computer, unless there is a `mobileToken`. */
  host: string;
  port: number;
  /** With this, a phone may use the API. Without it, only programs on this computer may. */
  mobileToken?: string | undefined;
  /** Whether the Android emulator, which has its own name for this computer, may too. */
  allowAndroidEmulator: boolean;
  allowedOrigins: string[];
  database: DatabaseTarget;
  platforms: PlatformConfig;
  quotas: Quotas;
  /** How long an author's profile on X is used before it is paid for again. */
  xProfileCacheDays: number;
  watchlistWindowDays: number;
  ai: AiConfig;
  briefingSchedule: BriefingSchedule;
}

/** A key alone is not enough to use it, because it may be set for other programs. */
function readAi(env: Env): AiConfig {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (env.AI_PROVIDER === 'mock') return { provider: 'mock', isConfigured: apiKey !== undefined };
  if (!apiKey) {
    throw new ConfigError(
      'AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY. Remove AI_PROVIDER to use the free mock instead.',
    );
  }
  return {
    provider: 'anthropic',
    isConfigured: true,
    apiKey,
    model: env.ANTHROPIC_MODEL,
    maxTokens: env.ANTHROPIC_MAX_TOKENS,
  };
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

/** Reports what is wrong as a `ConfigError`. */
export function parseEnv<Schema extends z.ZodType>(schema: Schema, env: RawEnv): z.output<Schema> {
  const result = schema.safeParse(env);
  if (!result.success) throw new ConfigError(z.prettifyError(result.error));
  return result.data;
}

/** Reads only where the data is. For programs that have no use for the other secrets. */
export function readDatabaseConfig(env: RawEnv): DatabaseTarget {
  const parsed = parseEnv(databaseEnvSchema, env);
  // Demo and real data never share a database.
  const defaultDataDir = parsed.ADAPTER_MODE === 'live' ? '.data/pglite-live' : '.data/pglite';
  return parsed.USE_PGLITE === 'true' || !parsed.DATABASE_URL
    ? { kind: 'pglite', dataDir: resolve(repoRoot, parsed.PGLITE_DATA_DIR ?? defaultDataDir) }
    : { kind: 'postgres', url: parsed.DATABASE_URL };
}

export function readConfig(env: RawEnv): Config {
  const parsed = parseEnv(envSchema, env);
  if (!isLoopbackHost(parsed.API_HOST) && !parsed.MOBILE_API_TOKEN) {
    throw new ConfigError(
      'API_HOST lets other devices connect, so it needs MOBILE_API_TOKEN: without one, anybody ' +
        `on your network could use your accounts. ${CREATE_TOKEN}`,
    );
  }
  if (parsed.X_MAX_READS_PER_SYNC || parsed.X_MAX_READS_PER_DAY) {
    throw new ConfigError(
      'X_MAX_READS_PER_SYNC and X_MAX_READS_PER_DAY no longer exist, because X charges more for ' +
        'some reads than for others. Remove them, and set X_MAX_MONTHLY_SPEND_CENTS (500, which is ' +
        '$5, if left out) and X_MAX_SYNC_SPEND_CENTS (100) instead.',
    );
  }
  return {
    host: parsed.API_HOST,
    port: parsed.API_PORT,
    mobileToken: parsed.MOBILE_API_TOKEN,
    allowAndroidEmulator: parsed.ALLOW_ANDROID_EMULATOR_HOST,
    allowedOrigins: parsed.WEB_ORIGINS,
    database: readDatabaseConfig(env),
    platforms: readPlatforms(parsed),
    quotas: {
      xSpend: {
        perMonth: parsed.X_MAX_MONTHLY_SPEND_CENTS,
        perSync: parsed.X_MAX_SYNC_SPEND_CENTS,
      },
      xWatchlistAccounts: parsed.X_MAX_WATCHLIST_ACCOUNTS,
      xReplyLinks: parsed.X_ALLOW_REPLY_LINKS,
      manualBriefingsPerDay: parsed.MAX_MANUAL_BRIEFINGS_PER_DAY,
      aiDraftsPerMonth: parsed.MAX_AI_DRAFTS_PER_MONTH,
    },
    xProfileCacheDays: parsed.X_PROFILE_CACHE_DAYS,
    watchlistWindowDays: parsed.WATCHLIST_WINDOW_DAYS,
    ai: readAi(parsed),
    briefingSchedule: {
      enabled: parsed.BRIEFING_SCHEDULE_ENABLED,
      hour: parsed.BRIEFING_SCHEDULE_HOUR,
      timeZone: parsed.BRIEFING_TIMEZONE,
    },
  };
}
