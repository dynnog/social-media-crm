import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADAPTER_MODES,
  AI_PROVIDER_NAMES,
  createTokenVault,
  DEFAULT_DATABASE_SCHEMA,
  isOwnDatabaseSchema,
  MICROS_PER_CENT,
  toCents,
  type OAuthClientConfig,
  type OAuthProviderName,
  type TokenVault,
} from '@social-crm/core';
import { z } from 'zod';
import type { StripePrices } from './billing/stripe.provider.js';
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

/**
 * - `local`: one user, on their own computer, without logins or plans.
 * - `supabase`: anybody with an Ura account, each with their own data and plan.
 */
export const AUTH_MODES = ['local', 'supabase'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

const postgresUrl = z
  .url({ protocol: /^postgres(?:ql)?$/, error: 'must be a postgres:// URL' })
  .optional();

/** One id, or several with commas in between: the current one and then those of earlier prices. */
const pricesSchema = optional
  .transform((ids) => (ids ? ids.split(',').map((id) => id.trim()) : []))
  .pipe(z.array(z.string().regex(/^price_\w+$/, 'must be price ids such as price_123')));

const databaseEnvSchema = z.object({
  AUTH_MODE: optional.pipe(z.enum(AUTH_MODES).default('local')),
  DATABASE_URL: optional.pipe(postgresUrl),
  DATABASE_DIRECT_URL: optional.pipe(postgresUrl),
  DB_SCHEMA: optional.pipe(
    z
      .string()
      .refine(isOwnDatabaseSchema, {
        error:
          'must be a schema of this app only, such as social_crm. Never public, auth or another one that other apps use',
      })
      .default(DEFAULT_DATABASE_SCHEMA),
  ),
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
  SUPABASE_URL: optional.pipe(webUrl.optional()),
  SUPABASE_PUBLISHABLE_KEY: optional,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_CREATOR_MONTHLY: pricesSchema,
  STRIPE_PRICE_CREATOR_ANNUAL: pricesSchema,
  STRIPE_PRICE_BUSINESS_MONTHLY: pricesSchema,
  STRIPE_PRICE_BUSINESS_ANNUAL: pricesSchema,
  STRIPE_PRICE_X_PACK_MONTHLY: pricesSchema,
  STRIPE_PRICE_X_PACK_ANNUAL: pricesSchema,
  STRIPE_PRICE_EXTRA_WHATSAPP_MONTHLY: pricesSchema,
  STRIPE_PRICE_EXTRA_WHATSAPP_ANNUAL: pricesSchema,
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

export type AuthConfig =
  | { mode: 'local' }
  | {
      mode: 'supabase';
      /** Without a path or a slash at the end. */
      url: string;
      /** Only needed for projects that still sign access tokens with a shared secret. */
      publishableKey: string | undefined;
    };

export type BillingConfig =
  | { provider: 'mock' }
  | { provider: 'stripe'; secretKey: string; webhookSecret: string; prices: StripePrices };

export type DatabaseTarget =
  | { kind: 'postgres'; url: string; schemaName: string }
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
  auth: AuthConfig;
  billing: BillingConfig;
  database: DatabaseTarget;
  platforms: PlatformConfig;
  quotas: Quotas;
  /** How long an author's profile on X is used before it is paid for again. */
  xProfileCacheDays: number;
  watchlistWindowDays: number;
  ai: AiConfig;
  briefingSchedule: BriefingSchedule;
}

function readAuth(env: Env): AuthConfig {
  if (env.AUTH_MODE === 'local') return { mode: 'local' };
  if (!env.SUPABASE_URL) {
    throw new ConfigError('AUTH_MODE=supabase needs SUPABASE_URL, such as https://abc.supabase.co');
  }
  const { origin, protocol, hostname, pathname } = new URL(env.SUPABASE_URL);
  if (pathname !== '/') throw new ConfigError('SUPABASE_URL must not have a path');
  if (protocol !== 'https:' && !isLoopbackHost(hostname)) {
    throw new ConfigError('SUPABASE_URL must be an https URL, because it says whose session is valid');
  }
  if (env.SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_secret_')) {
    throw new ConfigError('SUPABASE_PUBLISHABLE_KEY is a secret key. Use the publishable one');
  }
  if (env.MOBILE_API_TOKEN) {
    throw new ConfigError(
      'MOBILE_API_TOKEN is only for AUTH_MODE=local. With supabase, everybody signs in. Remove it.',
    );
  }
  if (env.BRIEFING_SCHEDULE_ENABLED) {
    throw new ConfigError(
      'BRIEFING_SCHEDULE_ENABLED is only for AUTH_MODE=local so far: there is one time zone for everybody.',
    );
  }
  return { mode: 'supabase', url: origin, publishableKey: env.SUPABASE_PUBLISHABLE_KEY };
}

/** Without a key, buying is only pretended. With one, everything has to be there. */
function readBilling(env: Env): BillingConfig {
  if (env.AUTH_MODE === 'local' || !env.STRIPE_SECRET_KEY) return { provider: 'mock' };
  const secretKey = env.STRIPE_SECRET_KEY;
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (!/^(?:sk|rk)_/.test(secretKey)) {
    throw new ConfigError('STRIPE_SECRET_KEY must be a secret or restricted key (sk_ or rk_)');
  }
  if (!webhookSecret?.startsWith('whsec_')) {
    throw new ConfigError(
      'STRIPE_SECRET_KEY needs STRIPE_WEBHOOK_SECRET (whsec_…): without it, nobody gets what they paid for',
    );
  }
  const prices: StripePrices = {
    creator: { month: env.STRIPE_PRICE_CREATOR_MONTHLY, year: env.STRIPE_PRICE_CREATOR_ANNUAL },
    business: { month: env.STRIPE_PRICE_BUSINESS_MONTHLY, year: env.STRIPE_PRICE_BUSINESS_ANNUAL },
    x_pack: { month: env.STRIPE_PRICE_X_PACK_MONTHLY, year: env.STRIPE_PRICE_X_PACK_ANNUAL },
    extra_whatsapp: {
      month: env.STRIPE_PRICE_EXTRA_WHATSAPP_MONTHLY,
      year: env.STRIPE_PRICE_EXTRA_WHATSAPP_ANNUAL,
    },
  };
  const all = Object.values(prices).flatMap(({ month, year }) => [...month, ...year]);
  if (new Set(all).size !== all.length) {
    throw new ConfigError('The same price is in STRIPE_PRICE_* more than once');
  }
  if (prices.creator.month.length === 0 || prices.business.month.length === 0) {
    throw new ConfigError(
      'STRIPE_SECRET_KEY needs at least STRIPE_PRICE_CREATOR_MONTHLY and STRIPE_PRICE_BUSINESS_MONTHLY',
    );
  }
  return { provider: 'stripe', secretKey, webhookSecret, prices };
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

/** Whether people sign in, for programs that need nothing else. */
export const readAuthMode = (env: RawEnv): AuthMode => parseEnv(databaseEnvSchema, env).AUTH_MODE;

/**
 * Reads only where the data is. For programs that have no use for the other secrets.
 *
 * With `keepsSettings`, the connection must not go through a pooler that hands each transaction
 * to another one: `DATABASE_DIRECT_URL` is for that.
 */
export function readDatabaseConfig(
  env: RawEnv,
  { keepsSettings = false }: { keepsSettings?: boolean } = {},
): DatabaseTarget {
  const parsed = parseEnv(databaseEnvSchema, env);
  if (parsed.USE_PGLITE === 'true' || !parsed.DATABASE_URL) {
    // Demo data, real data, and the data of many people never share a database.
    const defaultDataDir =
      parsed.AUTH_MODE === 'supabase'
        ? '.data/pglite-supabase'
        : parsed.ADAPTER_MODE === 'live'
          ? '.data/pglite-live'
          : '.data/pglite';
    return { kind: 'pglite', dataDir: resolve(repoRoot, parsed.PGLITE_DATA_DIR ?? defaultDataDir) };
  }
  const direct = keepsSettings ? parsed.DATABASE_DIRECT_URL : undefined;
  return { kind: 'postgres', url: direct ?? parsed.DATABASE_URL, schemaName: parsed.DB_SCHEMA };
}

export function readConfig(env: RawEnv): Config {
  const parsed = parseEnv(envSchema, env);
  const isLocal = parsed.AUTH_MODE === 'local';
  if (isLocal && !isLoopbackHost(parsed.API_HOST) && !parsed.MOBILE_API_TOKEN) {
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
    auth: readAuth(parsed),
    billing: readBilling(parsed),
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
