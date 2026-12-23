import { isAbsolute } from 'node:path';
import { VaultError } from '@social-crm/core';
import { describe, expect, it } from 'vitest';
import { ConfigError, readConfig } from '../src/config.js';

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
