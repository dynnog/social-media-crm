import { isAbsolute } from 'node:path';
import { VaultError } from '@social-crm/core';
import { describe, expect, it } from 'vitest';
import { ConfigError, readConfig, readDatabaseConfig } from '../src/config.js';
import { DEFAULT_QUOTAS } from '../src/index.js';

const url = 'postgres://localhost/crm';
const TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
const live = { ADAPTER_MODE: 'live', TOKEN_ENCRYPTION_KEY };

describe('readConfig', () => {
  it.each([{}, { DATABASE_URL: '' }, { DATABASE_URL: url, USE_PGLITE: 'true' }])(
    'uses the local PGlite database for %j',
    (env) => {
      const { database } = readConfig(env);
      expect(database.kind).toBe('pglite');
      expect(database.kind === 'pglite' && isAbsolute(database.dataDir)).toBe(true);
    },
  );

  it('uses Postgres when DATABASE_URL is set', () => {
    expect(readConfig({ DATABASE_URL: url }).database).toEqual({
      kind: 'postgres',
      url,
      schemaName: 'social_crm',
    });
  });

  it('uses the direct connection only for programs that need one', () => {
    const env = { DATABASE_URL: `${url}?a`, DATABASE_DIRECT_URL: `${url}?b`, DB_SCHEMA: 'crm_test' };
    const target = { kind: 'postgres', schemaName: 'crm_test' };
    expect(readDatabaseConfig(env)).toEqual({ ...target, url: `${url}?a` });
    expect(readDatabaseConfig(env, { keepsSettings: true })).toEqual({ ...target, url: `${url}?b` });
    const { DATABASE_URL } = env;
    expect(readDatabaseConfig({ DATABASE_URL }, { keepsSettings: true })).toMatchObject({ url: `${url}?a` });
  });

  it.each(['public', 'auth', 'storage', 'supabase_migrations', 'pg_temp', 'a"b', 'Public'])(
    'never works in the schema %j, which is not its own',
    (DB_SCHEMA) => expect(() => readConfig({ DATABASE_URL: url, DB_SCHEMA })).toThrow(/DB_SCHEMA/),
  );

  it.each([
    [undefined, 3],
    ['7', 7],
    ['0', 1],
    ['-5', 1],
    ['90', 30],
  ])('reads WATCHLIST_WINDOW_DAYS=%s as %s', (WATCHLIST_WINDOW_DAYS, days) => {
    expect(readConfig({ WATCHLIST_WINDOW_DAYS }).watchlistWindowDays).toBe(days);
  });

  it.each(['2.5', 'soon'])('rejects WATCHLIST_WINDOW_DAYS=%s', (WATCHLIST_WINDOW_DAYS) => {
    expect(() => readConfig({ WATCHLIST_WINDOW_DAYS })).toThrow(/WATCHLIST_WINDOW_DAYS/);
  });

  it('reads the port and origins, with defaults', () => {
    expect(readConfig({ API_PORT: '' }).port).toBe(4000);
    expect(readConfig({ API_PORT: '5000', WEB_ORIGINS: 'http://a, http://b' })).toMatchObject({
      port: 5000,
      allowedOrigins: ['http://a', 'http://b'],
    });
    expect(() => readConfig({ API_PORT: 'abc' })).toThrow(ConfigError);
  });
});

describe('limits', () => {
  it('have defaults, with money in micro-USD', () => {
    expect(readConfig({ X_MAX_MONTHLY_SPEND_CENTS: '' })).toMatchObject({
      quotas: {
        xSpend: { perMonth: 5_000_000, perSync: 1_000_000 },
        xWatchlistAccounts: 25,
        xReplyLinks: false,
        manualBriefingsPerDay: 1,
        aiDraftsPerMonth: 100,
      },
      xProfileCacheDays: 7,
    });
    expect(readConfig({}).quotas).toEqual(DEFAULT_QUOTAS);
  });

  it('can be changed', () => {
    const config = readConfig({
      X_MAX_MONTHLY_SPEND_CENTS: '1250',
      X_MAX_SYNC_SPEND_CENTS: '0',
      X_MAX_WATCHLIST_ACCOUNTS: '5',
      X_ALLOW_REPLY_LINKS: 'true',
      X_PROFILE_CACHE_DAYS: '30',
      MAX_MANUAL_BRIEFINGS_PER_DAY: '3',
      MAX_AI_DRAFTS_PER_MONTH: '200',
    });
    expect(config.quotas).toEqual({
      xSpend: { perMonth: 12_500_000, perSync: 0 },
      xWatchlistAccounts: 5,
      xReplyLinks: true,
      manualBriefingsPerDay: 3,
      aiDraftsPerMonth: 200,
    });
    expect(config.xProfileCacheDays).toBe(30);
  });

  it.each([
    ['X_MAX_MONTHLY_SPEND_CENTS', '4.99'],
    ['X_MAX_MONTHLY_SPEND_CENTS', '-1'],
    ['X_MAX_MONTHLY_SPEND_CENTS', '$5'],
    ['X_MAX_SYNC_SPEND_CENTS', '1e99'],
    ['X_MAX_WATCHLIST_ACCOUNTS', 'all'],
    ['X_ALLOW_REPLY_LINKS', 'yes'],
    ['MAX_MANUAL_BRIEFINGS_PER_DAY', '0.5'],
    ['MAX_AI_DRAFTS_PER_MONTH', '-5'],
  ])('refuse %s=%s', (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(ConfigError);
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });

  it.each(['X_MAX_READS_PER_SYNC', 'X_MAX_READS_PER_DAY'])(
    'say what replaced %s instead of ignoring it',
    (name) => {
      expect(() => readConfig({ [name]: '200' })).toThrow(ConfigError);
      expect(() => readConfig({ [name]: '200' })).toThrow(/X_MAX_MONTHLY_SPEND_CENTS/);
      expect(readConfig({ [name]: '' }).quotas).toEqual(DEFAULT_QUOTAS);
    },
  );
});

describe('letting a phone in', () => {
  const MOBILE_API_TOKEN = 'test-phone-0123456789-abcdefghijklm';

  it('only listens on this computer unless told otherwise', () => {
    expect(readConfig({ API_HOST: '', MOBILE_API_TOKEN: '' })).toMatchObject({
      host: 'localhost',
      mobileToken: undefined,
      allowAndroidEmulator: false,
    });
    for (const API_HOST of ['localhost', '127.0.0.1', '127.0.0.2', '::1']) {
      expect(readConfig({ API_HOST }).host).toBe(API_HOST);
    }
    expect(readConfig({ ALLOW_ANDROID_EMULATOR_HOST: 'true' }).allowAndroidEmulator).toBe(true);
  });

  it.each(['0.0.0.0', '::', '192.168.1.20', '10.0.2.2', '128.0.0.1', 'my-computer', '127.evil.example'])(
    'refuses to listen on %s without a token',
    (API_HOST) => {
      expect(() => readConfig({ API_HOST })).toThrow(ConfigError);
      expect(() => readConfig({ API_HOST })).toThrow(/MOBILE_API_TOKEN/);
      expect(readConfig({ API_HOST, MOBILE_API_TOKEN })).toMatchObject({
        host: API_HOST,
        mobileToken: MOBILE_API_TOKEN,
      });
    },
  );

  it.each([MOBILE_API_TOKEN.slice(0, 31), 'x'.repeat(40), `${MOBILE_API_TOKEN} with spaces`])(
    'refuses the weak token %j, without repeating it',
    (token) => {
      for (const API_HOST of ['localhost', '0.0.0.0']) {
        const attempt = () => readConfig({ API_HOST, MOBILE_API_TOKEN: token });
        expect(attempt).toThrow(ConfigError);
        expect(attempt).toThrow(/MOBILE_API_TOKEN/);
        expect(attempt).not.toThrow(token);
      }
    },
  );

  it.each(['http://0.0.0.0', '0.0.0.0:4000', 'a b', '*'])(
    'refuses the address %s',
    (API_HOST) => {
      expect(() => readConfig({ API_HOST, MOBILE_API_TOKEN })).toThrow(/API_HOST/);
    },
  );
});

describe('addresses', () => {
  it.each(['META_REDIRECT_URI', 'THREADS_REDIRECT_URI', 'X_REDIRECT_URI'])(
    'rejects a malformed %s, naming the setting but not the value',
    (name) => {
      for (const value of ['not-a-url', 'localhost:4000/callback', '//host/callback', 'ftp://host/callback']) {
        const attempt = () => readConfig({ ...live, X_CLIENT_ID: 'x', [name]: value });
        expect(attempt).toThrow(ConfigError);
        expect(attempt).toThrow(name);
        expect(attempt).not.toThrow(value);
      }
    },
  );

  it('passes a valid callback on exactly as written, because platforms compare it literally', () => {
    const X_REDIRECT_URI = 'https://Tunnel.example/api/oauth/x/callback';
    expect(readConfig({ ...live, X_CLIENT_ID: 'x', X_REDIRECT_URI }).platforms).toMatchObject({
      oauth: { x: { redirectUri: X_REDIRECT_URI } },
    });
  });

  it.each([
    ['http://localhost:3000/', ['http://localhost:3000']],
    ['http://localhost:3000/feed?a=1, HTTPS://App.Example:443', ['http://localhost:3000', 'https://app.example']],
    ['', ['http://localhost:3000', 'http://127.0.0.1:3000']],
  ])('reads WEB_ORIGINS=%s the way browsers send origins', (WEB_ORIGINS, allowedOrigins) => {
    expect(readConfig({ WEB_ORIGINS }).allowedOrigins).toEqual(allowedOrigins);
  });

  it.each(['localhost:3000', '*', 'null', 'file:///tmp', 'http://a,,http://b'])(
    'rejects WEB_ORIGINS=%s',
    (WEB_ORIGINS) => {
      expect(() => readConfig({ WEB_ORIGINS })).toThrow(ConfigError);
    },
  );
});

describe('platform mode', () => {
  it('is mock unless live is asked for, even with credentials present', () => {
    expect(readConfig({}).platforms).toEqual({ mode: 'mock' });
    expect(readConfig({ X_CLIENT_ID: 'id', TOKEN_ENCRYPTION_KEY }).platforms).toEqual({ mode: 'mock' });
    expect(() => readConfig({ ADAPTER_MODE: 'production' })).toThrow(ConfigError);
  });

  it('refuses to go live without a usable encryption key', () => {
    expect(() => readConfig({ ADAPTER_MODE: 'live' })).toThrow(/needs TOKEN_ENCRYPTION_KEY/);
    expect(() => readConfig({ ...live, TOKEN_ENCRYPTION_KEY: 'too-short' })).toThrow(VaultError);
  });

  it('keeps live data apart from demo data', () => {
    const dirOf = (env: Record<string, string>) => {
      const { database } = readConfig(env);
      return database.kind === 'pglite' ? database.dataDir : null;
    };
    expect(dirOf(live)).not.toBe(dirOf({}));
    expect(dirOf({ ...live, PGLITE_DATA_DIR: 'x' })).toBe(dirOf({ PGLITE_DATA_DIR: 'x' }));
  });

  it('reads each login, with default callbacks on the API port', () => {
    const { platforms } = readConfig({
      ...live,
      API_PORT: '5000',
      META_APP_ID: 'm',
      META_APP_SECRET: 'ms',
      X_CLIENT_ID: 'x',
    });
    expect(platforms).toMatchObject({
      mode: 'live',
      oauth: {
        meta: { clientId: 'm', redirectUri: 'http://localhost:5000/api/oauth/meta/callback' },
        x: { clientSecret: null, redirectUri: 'http://127.0.0.1:5000/api/oauth/x/callback' },
      },
    });
    expect(platforms.mode === 'live' && platforms.oauth.threads).toBeUndefined();
  });

  it('rejects half-configured logins without repeating the secret', () => {
    const attempt = () => readConfig({ ...live, META_APP_SECRET: 'hunter2' });
    expect(attempt).toThrow(/META_APP/);
    expect(attempt).not.toThrow(/hunter2/);
    expect(() => readConfig({ ...live, X_CLIENT_SECRET: 's' })).toThrow(ConfigError);
  });
});

describe('the database alone', () => {
  it('is read the same way, without needing any other secret', () => {
    for (const env of [
      {},
      { ADAPTER_MODE: 'live', TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32) },
      { PGLITE_DATA_DIR: 'elsewhere' },
      { DATABASE_URL: 'postgres://localhost/crm' },
      { DATABASE_URL: 'postgres://localhost/crm', USE_PGLITE: 'true' },
    ]) {
      expect(readDatabaseConfig(env)).toEqual(readConfig(env).database);
    }
    expect(readDatabaseConfig({ ADAPTER_MODE: 'live', AI_PROVIDER: 'anthropic' })).toMatchObject({
      dataDir: expect.stringMatching(/pglite-live$/) as string,
    });
  });
});

describe('AI and briefings', () => {
  const KEY = 'sk-ant-hunter2';

  it('uses the free mock unless Anthropic is asked for, even with a key present', () => {
    expect(readConfig({}).ai).toEqual({ provider: 'mock', isConfigured: false });
    expect(readConfig({ ANTHROPIC_API_KEY: KEY }).ai).toEqual({ provider: 'mock', isConfigured: true });
  });

  it('refuses Anthropic without a key', () => {
    for (const env of [{}, { ANTHROPIC_API_KEY: ' ' }]) {
      const attempt = () => readConfig({ AI_PROVIDER: 'anthropic', ...env });
      expect(attempt).toThrow(ConfigError);
      expect(attempt).toThrow(/AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY/);
    }
  });

  it('reads the model and the limit, with defaults', () => {
    const env = { AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: KEY };
    expect(readConfig(env).ai).toEqual({
      provider: 'anthropic',
      isConfigured: true,
      apiKey: KEY,
      model: 'claude-haiku-5-5',
      maxTokens: 4_096,
    });
    expect(
      readConfig({ ...env, ANTHROPIC_MODEL: 'claude-sonnet-5-6', ANTHROPIC_MAX_TOKENS: '8000' }).ai,
    ).toMatchObject({ model: 'claude-sonnet-5-6', maxTokens: 8_000 });
  });

  it('keeps the schedule off by default, and reads it', () => {
    expect(readConfig({}).briefingSchedule).toEqual({ enabled: false, hour: 8, timeZone: undefined });
    expect(
      readConfig({
        BRIEFING_SCHEDULE_ENABLED: 'true',
        BRIEFING_SCHEDULE_HOUR: '0',
        BRIEFING_TIMEZONE: 'Asia/Tokyo',
      }).briefingSchedule,
    ).toEqual({ enabled: true, hour: 0, timeZone: 'Asia/Tokyo' });
    expect(readConfig({ BRIEFING_TIMEZONE: 'local' }).briefingSchedule.timeZone).toBeUndefined();
  });

  it.each([
    ['AI_PROVIDER', 'openai'],
    ['ANTHROPIC_MAX_TOKENS', '10'],
    ['ANTHROPIC_MAX_TOKENS', 'many'],
    ['BRIEFING_SCHEDULE_ENABLED', 'yes'],
    ['BRIEFING_SCHEDULE_HOUR', '24'],
    ['BRIEFING_TIMEZONE', 'Mars/Olympus'],
  ])('rejects %s=%s, naming the setting', (name, value) => {
    const attempt = () => readConfig({ ANTHROPIC_API_KEY: KEY, [name]: value });
    expect(attempt).toThrow(ConfigError);
    expect(attempt).toThrow(name);
    expect(attempt).not.toThrow(KEY);
  });
});

describe('AUTH_MODE=supabase', () => {
  const supabase = { AUTH_MODE: 'supabase', SUPABASE_URL: 'https://abc.supabase.co/' };
  const stripe = {
    ...supabase,
    STRIPE_SECRET_KEY: 'sk_test_SECRET-VALUE',
    STRIPE_WEBHOOK_SECRET: 'whsec_SECRET-VALUE',
    STRIPE_PRICE_CREATOR_MONTHLY: 'price_new, price_old',
    STRIPE_PRICE_BUSINESS_MONTHLY: 'price_business',
  };
  const messageOf = (env: Record<string, string>): string => {
    try {
      readConfig(env);
      return '';
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return error instanceof Error ? error.message : '';
    }
  };

  it('is off unless asked for, and then needs a project', () => {
    expect(readConfig({ SUPABASE_URL: supabase.SUPABASE_URL })).toMatchObject({
      auth: { mode: 'local' },
      billing: { provider: 'mock' },
    });
    expect(readConfig(supabase)).toMatchObject({
      auth: { mode: 'supabase', url: 'https://abc.supabase.co' },
      billing: { provider: 'mock' },
    });
    expect(messageOf({ AUTH_MODE: 'supabase' })).toMatch(/needs SUPABASE_URL/);
    expect(messageOf({ AUTH_MODE: 'other' })).toMatch(/AUTH_MODE/);
  });

  it('may listen to other devices without a token, because everybody signs in', () => {
    expect(readConfig({ ...supabase, API_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
    expect(messageOf({ ...supabase, MOBILE_API_TOKEN: 'SECRET-VALUE-0123456789-abcdefghijkl' })).toMatch(
      /only for AUTH_MODE=local/,
    );
  });

  it.each([
    ['http://abc.supabase.co', /https/],
    ['https://abc.supabase.co/auth/v1', /path/],
  ])('refuses SUPABASE_URL=%s', (SUPABASE_URL, message) => {
    expect(messageOf({ ...supabase, SUPABASE_URL })).toMatch(message);
  });

  it('refuses a secret key where the public one belongs', () => {
    const message = messageOf({ ...supabase, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_SECRET-VALUE' });
    expect(message).toMatch(/publishable/);
    expect(message).not.toContain('SECRET-VALUE');
  });

  it('refuses a schedule that has one time zone for everybody', () => {
    expect(messageOf({ ...supabase, BRIEFING_SCHEDULE_ENABLED: 'true' })).toMatch(/BRIEFING_SCHEDULE/);
  });

  it('keeps its data apart from that of a personal installation', () => {
    const { database } = readConfig(supabase);
    expect(database.kind === 'pglite' && database.dataDir).toMatch(/pglite-supabase$/);
  });

  it('reads what is for sale', () => {
    expect(readConfig(stripe).billing).toEqual({
      provider: 'stripe',
      secretKey: 'sk_test_SECRET-VALUE',
      webhookSecret: 'whsec_SECRET-VALUE',
      prices: {
        creator: { month: ['price_new', 'price_old'], year: [] },
        business: { month: ['price_business'], year: [] },
        x_pack: { month: [], year: [] },
        extra_whatsapp: { month: [], year: [] },
      },
    });
    // On a personal installation nothing is.
    expect(readConfig({ ...stripe, AUTH_MODE: 'local' }).billing).toEqual({ provider: 'mock' });
  });

  it.each([
    [{ STRIPE_WEBHOOK_SECRET: '' }, /STRIPE_WEBHOOK_SECRET/],
    [{ STRIPE_SECRET_KEY: 'pk_test_SECRET-VALUE' }, /STRIPE_SECRET_KEY/],
    [{ STRIPE_PRICE_CREATOR_MONTHLY: '' }, /STRIPE_PRICE_CREATOR_MONTHLY/],
    [{ STRIPE_PRICE_CREATOR_ANNUAL: 'prod_1' }, /STRIPE_PRICE_CREATOR_ANNUAL/],
    [{ STRIPE_PRICE_X_PACK_MONTHLY: 'price_old' }, /more than once/],
  ])('refuses half a shop: %j', (change, message) => {
    const text = messageOf({ ...stripe, ...change });
    expect(text).toMatch(message);
    expect(text).not.toContain('SECRET-VALUE');
  });
});
