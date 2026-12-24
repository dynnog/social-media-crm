import { describe, expect, it } from 'vitest';
import { createTokenVault, redactSecrets, VaultError } from '../src/index.js';

const HEX_KEY = '00112233445566778899aabbccddeeff'.repeat(2);
const OTHER_KEY = 'ff'.repeat(32);
const TOKEN = 'super-secret-token-é🎉';
const vault = createTokenVault(HEX_KEY);

/** Changes one character without changing the length or the alphabet. */
const flip = (text: string, index: number) =>
  text.slice(0, index) + (text[index] === 'A' ? 'B' : 'A') + text.slice(index + 1);

describe('TokenVault', () => {
  it('round-trips and never shows the plaintext', async () => {
    const sealed = await vault.encrypt(TOKEN, 'x:1:access');
    expect(sealed).toMatch(/^v1\.[\w-]{16}\.[\w-]+$/);
    expect(sealed).not.toContain('secret');
    expect(await vault.decrypt(sealed, 'x:1:access')).toBe(TOKEN);
  });

  it('uses a new IV every time', async () => {
    const sealed = await Promise.all(Array.from({ length: 50 }, () => vault.encrypt(TOKEN, 'c')));
    expect(new Set(sealed.map((value) => value.split('.')[1])).size).toBe(50);
    expect(new Set(sealed).size).toBe(50);
  });

  it('accepts the same key as hex, base64 and URL-safe base64', async () => {
    const sealed = await createTokenVault(OTHER_KEY).encrypt(TOKEN, 'c');
    const base64 = `${'/'.repeat(42)}8=`;
    for (const key of [OTHER_KEY.toUpperCase(), base64, base64.replaceAll('/', '_')]) {
      expect(await createTokenVault(key).decrypt(sealed, 'c')).toBe(TOKEN);
    }
  });

  it.each([
    ['another key', async (sealed: string) => createTokenVault(OTHER_KEY).decrypt(sealed, 'c')],
    ['another context', (sealed: string) => vault.decrypt(sealed, 'other')],
    ['a changed IV', (sealed: string) => vault.decrypt(flip(sealed, 4), 'c')],
    ['changed ciphertext', (sealed: string) => vault.decrypt(flip(sealed, 21), 'c')],
    ['a changed tag', (sealed: string) => vault.decrypt(flip(sealed, sealed.length - 5), 'c')],
    ['truncation', (sealed: string) => vault.decrypt(sealed.slice(0, -4), 'c')],
    ['an unknown key version', (sealed: string) => vault.decrypt(`v2${sealed.slice(2)}`, 'c')],
    ['text that was never encrypted', () => vault.decrypt('plain-token', 'c')],
    ['an empty value', () => vault.decrypt('', 'c')],
  ])('rejects %s without leaking anything', async (_name, attempt) => {
    const sealed = await vault.encrypt(TOKEN, 'c');
    const error: unknown = await attempt(sealed).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VaultError);
    expect(error).toMatchObject({ code: 'VAULT_FAILED' });
    expect(error).not.toHaveProperty('cause');
    expect(String(error)).not.toContain(sealed.slice(5));
  });

  it.each(['', 'short', 'ab'.repeat(16), 'ab'.repeat(31), 'zz'.repeat(32), 'a'.repeat(44), '!'.repeat(44)])(
    'refuses the key %j immediately, without repeating it',
    (key) => {
      expect(() => createTokenVault(key)).toThrow(VaultError);
      if (key) expect(() => createTokenVault(key)).not.toThrow(key);
    },
  );
});

describe('redactSecrets', () => {
  it.each([
    'GET https://graph.facebook.com/me?access_token=SECRET123&fields=id',
    'body: client_secret=SECRET123&grant_type=x',
    '{"refresh_token":"SECRET123","n":1}',
    'authorization: Bearer SECRET123SECRET123',
    'authorization: bearer SECRET123SECRET123',
    'AUTHORIZATION: BASIC SECRET123SECRET123',
    'TOKEN_ENCRYPTION_KEY=SECRET123',
    '{"TOKEN_ENCRYPTION_KEY": "SECRET123"}',
    'MOBILE_API_TOKEN=SECRET123',
    '/api/oauth/x/callback?state=SECRET123&code=SECRET123',
    'STRIPE_SECRET_KEY=SECRET123',
    'Invalid API Key provided: sk_test_SECRET123SECRET123',
    'signed with whsec_SECRET123SECRET123',
    'stripe-signature: t=1,v1=SECRET123',
    'the token ucrm_mcp_SECRET123-SECRET123 of an agent',
    'session eyJSECRET123.eyJSECRET123.SECRET123 is over',
    'connect to postgres://postgres.abc:SECRET123@db.example.com:5432/postgres failed',
    'DATABASE_DIRECT_URL=postgres://a:SECRET123@localhost/x',
  ])('cleans %s', (text) => {
    expect(redactSecrets(text)).not.toContain('SECRET123');
  });

  it('leaves ordinary text alone', () => {
    const text = '{"code":"NOT_FOUND","state":"CA"} The basic plan has no bearer tokens, see https://example.com:8443/a@b and risk_level';
    expect(redactSecrets(text)).toBe(text);
  });
});
