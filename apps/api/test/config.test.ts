import { isAbsolute } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

const url = 'postgres://localhost/crm';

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

  it('reads the port and origins, with defaults', () => {
    expect(readConfig({ API_PORT: '' }).port).toBe(4000);
    expect(readConfig({ API_PORT: '5000', WEB_ORIGINS: 'http://a, http://b' })).toMatchObject({
      port: 5000,
      allowedOrigins: ['http://a', 'http://b'],
    });
    expect(() => readConfig({ API_PORT: 'abc' })).toThrow();
  });
});
