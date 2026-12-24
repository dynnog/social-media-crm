import { createHmac } from 'node:crypto';
import { AuthenticationError, AuthUnavailableError } from '@social-crm/core';
import { exportSPKI, SignJWT, UnsecuredJWT } from 'jose';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSupabaseVerifier } from '../src/auth/supabase-jwt.js';
import {
  createSupabase,
  DAY_MS,
  fakeFetch,
  ISSUER,
  NOW,
  PROJECT,
  startSaas,
  WEB,
  type Answer,
  type Saas,
} from './support/saas.js';

const ANA = '00000000-0000-4000-8000-00000000000a';
const SECRET = new TextEncoder().encode('the-shared-secret-of-an-older-project');
const PUBLISHABLE = 'sb_publishable_1';

let supabase: Awaited<ReturnType<typeof createSupabase>>;
beforeAll(async () => {
  supabase = await createSupabase();
});

function setUp(options: { answer?: Answer; publishableKey?: string } = {}) {
  const { fetch, seen } = fakeFetch(options.answer ?? (() => Response.json(supabase.jwks)));
  let now = NOW;
  const verify = createSupabaseVerifier({
    url: PROJECT,
    publishableKey: options.publishableKey,
    fetch,
    now: () => now,
  });
  return { verify, seen, wait: (ms: number) => (now = new Date(now.getTime() + ms)) };
}
const seconds = Math.floor(NOW.getTime() / 1_000);
const claims = { iss: ISSUER, aud: 'authenticated', role: 'authenticated', sub: ANA, exp: seconds + 3_600 };

describe('tokens with an asymmetric signature', () => {
  it.each(['ES256', 'RS256'] as const)('accepts %s, asking for the keys once', async (algorithm) => {
    const project = await createSupabase(algorithm);
    const { verify, seen } = setUp({ answer: () => Response.json(project.jwks) });
    const user = { authUserId: ANA, email: '000a@example.com' };
    expect(await verify(await project.sign(ANA))).toEqual(user);
    expect(await verify(await project.sign(ANA))).toEqual(user);
    expect(seen.map(({ url }) => url)).toEqual([`${ISSUER}/.well-known/jwks.json`]);
  });

  it('allows for clocks that differ a little, but not for more', async () => {
    const { verify } = setUp();
    await verify(await supabase.sign(ANA, { lifetime: -3 }));
    await expect(verify(await supabase.sign(ANA, { lifetime: -10 }))).rejects.toThrow(AuthenticationError);
  });

  it.each<[string, () => Promise<string> | string]>([
    ['expired', () => supabase.sign(ANA, { lifetime: -60 })],
    ['not valid yet', () => supabase.sign(ANA, { nbf: seconds + 600 })],
    ['of another project', () => supabase.sign(ANA, { iss: 'https://evil.supabase.co/auth/v1' })],
    ['for another audience', () => supabase.sign(ANA, { aud: 'other' })],
    ['without an audience', () => supabase.sign(ANA, { aud: undefined })],
    ['that never expires', () => supabase.sign(ANA, { exp: undefined })],
    ['without a user', () => supabase.sign(ANA, { sub: undefined })],
    ['whose user is no id', () => supabase.sign("' or 1=1 --")],
    ['of a key, not a user', () => supabase.sign(ANA, { role: 'service_role' })],
    ['of an anonymous user', () => supabase.sign(ANA, { is_anonymous: true })],
    ['signed by somebody else', async () => (await createSupabase()).sign(ANA)],
    ['without a signature', () => new UnsecuredJWT(claims).encode()],
    [
      'that was changed',
      async () => {
        const [head, , signature] = (await supabase.sign(ANA)).split('.');
        const other = Buffer.from(JSON.stringify({ ...claims, sub: ANA.replace('a', 'b') }));
        return `${head}.${other.toString('base64url')}.${signature}`;
      },
    ],
    [
      // The public key is known to everyone, so it must not count as a secret.
      'signed with the public key as if that were a secret',
      async () => {
        const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
        const text = `${encode({ alg: 'HS256', kid: 'key-1' })}.${encode(claims)}`;
        const pem = await exportSPKI(supabase.publicKey);
        return `${text}.${createHmac('sha256', pem).update(text).digest('base64url')}`;
      },
    ],
    ['that is none', () => 'abc'],
    ['that is almost one', () => 'a.b.c'],
    ['that is empty', () => '..'],
  ])('refuses one %s', async (_name, make) => {
    const { verify } = setUp();
    await expect(verify(await make())).rejects.toBeInstanceOf(AuthenticationError);
  });

  it.each<[string, Answer]>([
    ['is down', () => new Response('no', { status: 500 })],
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
    ['answers nonsense', () => new Response('<html>')],
  ])('does not blame the token if Supabase %s', async (_name, answer) => {
    const { verify } = setUp({ answer });
    await expect(verify(await supabase.sign(ANA))).rejects.toBeInstanceOf(AuthUnavailableError);
  });
});

describe('tokens of older projects, signed with a shared secret', () => {
  const sign = (change: object = {}) =>
    new SignJWT({ ...claims, email: 'ana@example.com', ...change })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(SECRET);
  /** Supabase checks the signature, which here means that it knows the token. */
  const legacy = (id = ANA) => {
    const known = new Set<string>();
    const answer: Answer = ({ headers }) =>
      known.has(headers.get('authorization') ?? '')
        ? Response.json({ id, email: 'ana@example.com' })
        : Response.json({ msg: 'invalid JWT' }, { status: 403 });
    return { answer, know: (token: string) => known.add(`Bearer ${token}`) };
  };

  it('asks Supabase, and remembers the answer for a minute', async () => {
    const { answer, know } = legacy();
    const { verify, seen, wait } = setUp({ answer, publishableKey: PUBLISHABLE });
    const token = await sign();
    know(token);
    expect(await verify(token)).toEqual({ authUserId: ANA, email: 'ana@example.com' });
    await verify(token);
    expect(seen.map(({ url }) => url)).toEqual([`${ISSUER}/user`]);
    expect(seen[0]?.headers.get('apikey')).toBe(PUBLISHABLE);
    wait(61_000);
    await verify(token);
    expect(seen).toHaveLength(2);
    wait(3_600_000);
    await expect(verify(token)).rejects.toBeInstanceOf(AuthenticationError);
    expect(seen).toHaveLength(2);
  });

  it('refuses what Supabase does not know, or knows as somebody else', async () => {
    const { verify } = setUp({ answer: legacy().answer, publishableKey: PUBLISHABLE });
    await expect(verify(await sign())).rejects.toBeInstanceOf(AuthenticationError);

    const other = legacy('00000000-0000-4000-8000-00000000000b');
    const token = await sign();
    other.know(token);
    const mixed = setUp({ answer: other.answer, publishableKey: PUBLISHABLE });
    await expect(mixed.verify(token)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it.each([
    ['expired', { exp: seconds - 60 }],
    ['of another project', { iss: 'supabase' }],
    ['for another audience', { aud: 'anon' }],
    ['that never expires', { exp: undefined }],
    ['of a key', { role: 'anon' }],
    ['of an anonymous user', { is_anonymous: true }],
  ])('does not even ask about one %s', async (_name, change) => {
    const { verify, seen } = setUp({ publishableKey: PUBLISHABLE });
    await expect(verify(await sign(change))).rejects.toBeInstanceOf(AuthenticationError);
    expect(seen).toEqual([]);
  });

  it('refuses them all without the publishable key', async () => {
    const { verify, seen } = setUp();
    await expect(verify(await sign())).rejects.toBeInstanceOf(AuthenticationError);
    expect(seen).toEqual([]);
  });

  it('does not let made-up tokens flood Supabase', async () => {
    const open: ((response: Response) => void)[] = [];
    const answer: Answer = () => new Promise((resolve) => open.push(resolve));
    const { verify } = setUp({ answer, publishableKey: PUBLISHABLE });
    const tokens = await Promise.all(Array.from({ length: 30 }, (_, index) => sign({ jti: `${index}` })));
    const all = Promise.allSettled(tokens.map((token) => verify(token)));
    await expect.poll(() => open.length).toBe(10);
    for (const finish of open) finish(new Response('no', { status: 403 }));
    const reasons = (await all).map((result) => (result.status === 'rejected' ? result.reason : null) as unknown);
    expect(reasons.filter((reason) => reason instanceof AuthUnavailableError)).toHaveLength(20);
    expect(reasons.filter((reason) => reason instanceof AuthenticationError)).toHaveLength(10);
  });

  it('does not blame the token if Supabase is down', async () => {
    const answer: Answer = () => new Response('no', { status: 502 });
    const { verify } = setUp({ answer, publishableKey: PUBLISHABLE });
    await expect(verify(await sign())).rejects.toBeInstanceOf(AuthUnavailableError);
  });
});

describe('the API with logins', () => {
  let saas: Saas;
  afterEach(() => saas.close());

  it('lets nobody in without a valid token', async () => {
    saas = await startSaas();
    const token = await saas.supabase.sign(ANA);
    const expired = await saas.supabase.sign(ANA, { lifetime: -60 });
    for (const authorization of [undefined, '', 'Bearer', 'Bearer ', `Basic ${token}`, token, `Bearer ${token} x`, `Bearer ${expired}`]) {
      const response = await saas.app.inject({
        url: '/api/feed',
        headers: { ...(authorization !== undefined && { authorization }) },
      });
      expect(response.statusCode, authorization).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
    }
    // Being on the same computer or at a known address does not help either.
    const local = await saas.app.inject({ url: '/api/accounts', headers: { host: 'localhost' } });
    expect(local.statusCode).toBe(401);
    expect(await saas.repositories.users.find(ANA)).toBeNull();
    expect(saas.logged()).not.toContain('eyJ');
  });

  it('protects every route but the few that others call', async () => {
    saas = await startSaas();
    const urls = [
      ...['accounts', 'feed', 'contacts', 'briefings', 'briefings/latest', 'usage', 'config/capabilities'],
      ...['billing/status', 'mcp/tokens', 'mcp/consent', 'oauth/x/start', 'unknown'],
    ];
    for (const url of urls) {
      expect((await saas.app.inject(`/api/${url}`)).statusCode, url).toBe(401);
    }
    for (const url of ['sync', 'billing/checkout', 'billing/portal', 'mcp/tokens', 'mcp/consent', 'oauth/x/complete']) {
      const response = await saas.app.inject({ method: 'POST', url: `/api/${url}`, payload: {} });
      expect(response.statusCode, url).toBe(401);
    }
    expect((await saas.app.inject('/health')).statusCode).toBe(200);
  });

  it('answers the web app and refuses other sites, even with a token', async () => {
    saas = await startSaas();
    const preflight = await saas.app.inject({
      method: 'OPTIONS',
      url: '/api/feed',
      headers: {
        origin: WEB,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(WEB);
    expect(preflight.headers['access-control-allow-headers']).toBe('authorization');
    // Without this, the browser would hide from the web app that the session has expired.
    const refused = await saas.app.inject({ url: '/api/feed', headers: { origin: WEB } });
    expect(refused.statusCode).toBe(401);
    expect(refused.headers['access-control-allow-origin']).toBe(WEB);

    const authorization = `Bearer ${await saas.supabase.sign(ANA)}`;
    const evil = await saas.app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { authorization, origin: 'https://evil.example' },
    });
    expect(evil.statusCode).toBe(403);
  });

  it('adds somebody with a trial when they first come, once', async () => {
    saas = await startSaas();
    const ana = saas.as(ANA);
    const responses = await Promise.all(Array.from({ length: 6 }, () => ana.send('GET', '/api/billing/status')));
    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        plan: { tier: 'creator', source: 'trial', trialDaysLeft: 14 },
        trialEndsAt: new Date(NOW.getTime() + 14 * DAY_MS).toISOString(),
      });
    }
    // Coming back later goes on with the same trial.
    saas.setNow(new Date(NOW.getTime() + 13.5 * DAY_MS));
    expect((await ana.send('GET', '/api/billing/status')).json()).toMatchObject({
      plan: { source: 'trial', trialDaysLeft: 1 },
    });
    const { rows } = (await saas.connection.db.execute(
      'select email, display_name from users',
    )) as unknown as { rows: { email: string }[] };
    // The address is not ours to keep.
    expect(rows).toEqual([{ email: `${ANA}@ura.invalid`, display_name: 'Ura user' }]);
  });
});
