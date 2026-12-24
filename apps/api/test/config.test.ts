import { isAbsolute } from 'node:path';
import { VaultError } from '@social-crm/core';
import { describe, expect, it } from 'vitest';
import { ConfigError, readConfig, readDatabaseConfig } from '../src/config.js';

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
    expect(readConfig({ DATABASE_URL: url }).database).toEqual({ kind: 'postgres', url });
  });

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

  it('reads the port, origins and read limits, with defaults', () => {
    expect(readConfig({ API_PORT: '' })).toMatchObject({
      port: 4000,
      xReadLimits: { perSync: 100, perDay: 200 },
    });
    expect(
      readConfig({
        API_PORT: '5000',
        WEB_ORIGINS: 'http://a, http://b',
        X_MAX_READS_PER_SYNC: '10',
        X_MAX_READS_PER_DAY: '0',
      }),
    ).toMatchObject({
      port: 5000,
      allowedOrigins: ['http://a', 'http://b'],
      xReadLimits: { perSync: 10, perDay: 0 },
    });
    for (const env of [{ API_PORT: 'abc' }, { X_MAX_READS_PER_DAY: '-1' }, { X_MAX_READS_PER_SYNC: 'lots' }]) {
      expect(() => readConfig(env)).toThrow(ConfigError);
    }
  });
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
