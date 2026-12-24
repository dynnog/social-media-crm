import {
  createTokenVault,
  MCP_META_CONSENT_VERSION,
  mcpConsentSchema,
  mcpTokenListSchema,
  newMcpTokenSchema,
  stableId,
  usageOverviewSchema,
  type OAuthProvider,
  type OAuthTokens,
  type Platform,
} from '@social-crm/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fillFor, type Filled } from '../../../packages/db/test/support/exercise.js';
import { createCredentialStore } from '../src/services/credential-store.js';
import { NOW, startSaas, WEB, type Saas, type SignedIn } from './support/saas.js';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BEN = '00000000-0000-4000-8000-00000000000b';

let saas: Saas;
afterEach(() => saas.close());

describe('what belongs to somebody else', () => {
  let ana: Filled;
  let ben: Filled;
  let asBen: SignedIn;
  beforeEach(async () => {
    saas = await startSaas();
    ana = await fillFor(saas.repositories, ANA);
    ben = await fillFor(saas.repositories, BEN);
    asBen = saas.as(BEN);
  });

  it('does not exist, whatever is tried with its id', async () => {
    const { post, contact, accountId, comment, token } = ana;
    const reply = { connectedAccountId: ben.accountId, body: 'Hi' };
    const missing = stableId('contact', 'missing');
    const tries: [Parameters<SignedIn['send']>[0], string, object?][] = [
      ['GET', `/api/posts/${post.id}/comments`],
      ['POST', `/api/posts/${post.id}/triage`, {}],
      ['POST', `/api/posts/${post.id}/replies`, reply],
      ['POST', `/api/posts/${ben.post.id}/replies`, { ...reply, connectedAccountId: accountId }],
      ['POST', `/api/posts/${ben.post.id}/replies`, { ...reply, parentCommentId: comment.id }],
      ['GET', `/api/contacts/${contact.id}`],
      ['PATCH', `/api/contacts/${contact.id}`, { notes: 'x' }],
      ['DELETE', `/api/contacts/${contact.id}`],
      ['POST', `/api/contacts/${contact.id}/interactions`, {}],
      ['POST', `/api/contacts/${contact.id}/follow-up/complete`, {}],
      ['POST', '/api/contacts/feed-selection', { includeIds: [contact.id] }],
      ['POST', '/api/contacts/import/x-following', { connectedAccountId: accountId }],
      ['POST', '/api/sync', { connectedAccountId: accountId }],
      ['POST', '/api/ai/repurpose', { sourcePostId: post.id, targetPlatforms: ['x'] }],
      ['DELETE', `/api/mcp/tokens/${token.id}`],
    ];
    for (const [method, url, payload] of tries) {
      const response = await asBen.send(method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    // Exactly the answer for something that nobody has.
    const theirs = await asBen.send('GET', `/api/contacts/${contact.id}`);
    const nobodys = await asBen.send('GET', `/api/contacts/${missing}`);
    expect(theirs.body.replaceAll(contact.id, missing)).toBe(nobodys.body);
    // And Ana's data is as it was.
    expect((await saas.as(ANA).send('GET', `/api/contacts/${contact.id}`)).json()).toMatchObject({
      notes: `Notes of ${ANA}`,
    });
  });

  it('is in no list', async () => {
    const anas = [ana.userId, ana.accountId, ana.post.id, ana.contact.id, ana.comment.id, ana.token.id, ANA];
    for (const url of [
      ...['/api/accounts', '/api/feed', '/api/contacts', '/api/briefings', '/api/briefings/latest'],
      ...['/api/usage', '/api/billing/status', '/api/mcp/tokens', '/api/mcp/consent'],
      `/api/feed?connectedAccountId=${ana.accountId}`,
      `/api/feed?contactId=${ana.contact.id}`,
      `/api/contacts?q=${ANA}`,
    ]) {
      const { statusCode, body } = await asBen.send('GET', url);
      expect(statusCode, url).toBe(200);
      for (const id of anas) expect(body, url).not.toContain(id);
    }
    const { items } = (await asBen.send('GET', `/api/feed?contactId=${ana.contact.id}`)).json<{ items: [] }>();
    expect(items).toEqual([]);
    // Ben sees his own.
    expect((await asBen.send('GET', '/api/feed')).body).toContain(ben.post.id);
  });

  it('cannot be reached by naming its owner', async () => {
    const forged = await asBen.send('POST', '/api/contacts', { displayName: 'Mine', userId: ana.userId });
    expect(forged.statusCode).toBe(201);
    expect(forged.json()).toMatchObject({ userId: ben.userId });
    expect((await asBen.send('GET', `/api/accounts?userId=${ana.userId}`)).body).not.toContain(ana.accountId);
  });
});

describe('connecting an account', () => {
  const vault = createTokenVault('ab'.repeat(32));
  const tokens: OAuthTokens = { accessToken: 'ACCESS', refreshToken: null, expiresAt: null };
  let granted: { platform: Platform; key: string }[];

  const provider = (name: OAuthProvider['name'], platforms: Platform[]): OAuthProvider => ({
    name,
    platforms,
    authorizeUrl: ({ state }) => `https://login.example/?state=${state}`,
    refresh: async () => tokens,
    connect: async () =>
      granted.map(({ platform, key }) => ({
        platform,
        platformAccountId: key,
        handle: key,
        displayName: key,
        tokens,
      })),
  });
  beforeEach(async () => {
    granted = [{ platform: 'instagram', key: 'ig1' }];
    const providers = [provider('meta', ['instagram', 'facebook']), provider('x', ['x'])];
    saas = await startSaas(({ accounts }) => ({
      live: {
        providers,
        vault,
        credentials: createCredentialStore({
          accounts,
          vault,
          providers,
          acceptsTokensWithoutOwner: false,
          now: () => NOW,
        }),
      },
    }));
  });

  const start = async (user: SignedIn, platform = 'meta'): Promise<string> => {
    const response = await user.send('POST', `/api/oauth/${platform}/start`, {});
    expect(response.statusCode).toBe(200);
    return new URL(response.json<{ url: string }>().url).searchParams.get('state') ?? '';
  };
  const complete = (user: SignedIn, state: string, platform = 'meta') =>
    user.send('POST', `/api/oauth/${platform}/complete`, { state, code: 'the-code' });

  it('works for whoever began it, and only once', async () => {
    const ana = saas.as(ANA);
    const state = await start(ana);
    const done = await complete(ana, state);
    expect(done.json()).toEqual({
      connectedAccountIds: [stableId('account', 'instagram', 'ig1')],
      leftOut: 0,
    });
    expect((await complete(ana, state)).statusCode).toBe(400);
    // Sealed for her, so that a copy in another row would not open.
    const [row] = await saas.repositories.accounts.list(await ana.userId());
    const stored = await saas.repositories.accounts.findCredentials(await ana.userId(), row?.id ?? '');
    const context = `${await ana.userId()}:instagram:ig1:access`;
    expect(await vault.decrypt(stored?.encryptedAccessToken ?? '', context)).toBe('ACCESS');
    await expect(vault.decrypt(stored?.encryptedAccessToken ?? '', 'instagram:ig1:access')).rejects.toThrow();
  });

  it('cannot be finished by somebody else, in either direction', async () => {
    const [ana, ben] = [saas.as(ANA), saas.as(BEN)];
    // Ben gets Ana to open his link. Her account must not end up with him, or his with her.
    const state = await start(ben);
    expect((await complete(ana, state)).statusCode).toBe(400);
    // It is used up by that, too.
    expect((await complete(ben, state)).statusCode).toBe(400);
    for (const user of [ana, ben]) {
      expect((await user.send('GET', '/api/accounts')).json()).toEqual({ items: [] });
    }
  });

  it('goes on in the web app, where it is known who is signed in', async () => {
    const state = await start(saas.as(ANA));
    const response = await saas.app.inject({
      url: '/api/oauth/meta/callback',
      query: { state, code: 'the-code' },
      headers: { host: 'api.example.com' },
      remoteAddress: '203.0.113.7',
    });
    expect(response.statusCode).toBe(302);
    // After the #, so that it stays in the browser.
    expect(response.headers.location).toBe(`${WEB}/connect#platform=meta&oauth_code=the-code&oauth_state=${state}`);
    // Nothing has happened yet.
    expect((await saas.as(ANA).send('GET', '/api/accounts')).json()).toEqual({ items: [] });
    expect((await complete(saas.as(ANA), state)).statusCode).toBe(200);
  });

  it('does not take an account from another user', async () => {
    const [ana, ben] = [saas.as(ANA), saas.as(BEN)];
    await complete(ana, await start(ana));
    const response = await complete(ben, await start(ben));
    expect(response.statusCode).toBe(409);
    expect((await ana.send('GET', '/api/accounts')).json<{ items: [] }>().items).toHaveLength(1);
  });

  it('keeps to the plan, but always renews what is there', async () => {
    const ana = saas.as(ANA);
    // Creator, from the trial: five, and none of them on X.
    granted = Array.from({ length: 7 }, (_, index) => ({ platform: 'facebook', key: `page${index}` }));
    const first = await complete(ana, await start(ana));
    expect(first.json()).toMatchObject({ leftOut: 2 });
    expect(first.json<{ connectedAccountIds: string[] }>().connectedAccountIds).toHaveLength(5);

    granted = [{ platform: 'facebook', key: 'page0' }];
    expect((await complete(ana, await start(ana))).json()).toMatchObject({ leftOut: 0 });
    granted = [{ platform: 'facebook', key: 'another' }];
    const full = await complete(ana, await start(ana));
    expect(full.statusCode).toBe(403);
    expect(full.json()).toMatchObject({
      error: {
        code: 'PLAN_LIMIT_REACHED',
        upgrade: { feature: 'connected_accounts', tier: 'creator', upgradeTo: ['business'] },
      },
    });
    const x = await ana.send('POST', '/api/oauth/x/start', {});
    expect(x.statusCode).toBe(403);
    expect(x.json()).toMatchObject({
      error: { upgrade: { feature: 'x_accounts', upgradeTo: ['business'] } },
    });
    expect(usageOverviewSchema.parse((await ana.send('GET', '/api/usage')).json())).toMatchObject({
      connectedAccounts: { limit: 5, used: 5 },
    });
  });
});

describe('tokens for the MCP server', () => {
  beforeEach(async () => {
    saas = await startSaas();
  });

  it('are shown once, and stored only as a hash', async () => {
    const ana = saas.as(ANA);
    const created = await ana.send('POST', '/api/mcp/tokens', { label: ' Claude ' });
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const { token, ...shown } = newMcpTokenSchema.parse(created.json());
    expect(token).toMatch(/^ucrm_mcp_[\w-]{43}$/);
    expect(shown).toMatchObject({ label: 'Claude', prefix: token.slice(0, 13), revokedAt: null });

    const list = await ana.send('GET', '/api/mcp/tokens');
    expect(mcpTokenListSchema.parse(list.json()).items).toEqual([shown]);
    const stored = JSON.stringify(await saas.connection.db.execute('select * from mcp_api_tokens'));
    for (const text of [list.body, stored, saas.logged()]) expect(text).not.toContain(token);
    expect(stored).toMatch(/[0-9a-f]{64}/);
  });

  it('can be revoked by their owner only', async () => {
    const [ana, ben] = [saas.as(ANA), saas.as(BEN)];
    const { id } = (await ana.send('POST', '/api/mcp/tokens', { label: 'A' })).json<{ id: string }>();
    expect((await ben.send('DELETE', `/api/mcp/tokens/${id}`)).statusCode).toBe(404);
    expect((await ana.send('DELETE', `/api/mcp/tokens/${id}`)).statusCode).toBe(204);
    const { items } = mcpTokenListSchema.parse((await ana.send('GET', '/api/mcp/tokens')).json());
    expect(items[0]?.revokedAt).not.toBeNull();
    expect((await ben.send('GET', '/api/mcp/tokens')).json()).toEqual({ items: [] });
  });

  it('are limited in number and need a name', async () => {
    const ana = saas.as(ANA);
    expect((await ana.send('POST', '/api/mcp/tokens', { label: ' ' })).statusCode).toBe(400);
    const made = await Promise.all(
      Array.from({ length: 12 }, () => ana.send('POST', '/api/mcp/tokens', { label: 'A' })),
    );
    expect(made.filter(({ statusCode }) => statusCode === 201)).toHaveLength(10);
    expect(made.filter(({ statusCode }) => statusCode === 409)).toHaveLength(2);
  });
});

describe('consent to share data from Meta', () => {
  it('is given by each user for themselves, to the version they were shown', async () => {
    saas = await startSaas();
    const [ana, ben] = [saas.as(ANA), saas.as(BEN)];
    const read = async (user: SignedIn) =>
      mcpConsentSchema.parse((await user.send('GET', '/api/mcp/consent')).json());
    const none = { isGranted: false, grantedAt: null, version: null, currentVersion: MCP_META_CONSENT_VERSION };
    expect(await read(ana)).toEqual(none);

    for (const payload of [{ granted: true }, { granted: true, version: '2020-01' }, {}, { granted: 'yes' }]) {
      expect((await ana.send('POST', '/api/mcp/consent', payload)).statusCode).toBe(400);
    }
    const granted = await ana.send('POST', '/api/mcp/consent', { granted: true, version: MCP_META_CONSENT_VERSION });
    expect(mcpConsentSchema.parse(granted.json())).toMatchObject({
      isGranted: true,
      grantedAt: '2026-06-01T12:00:00.000Z',
    });
    expect(await read(ben)).toEqual(none);
    expect((await ana.send('POST', '/api/mcp/consent', { granted: false })).json()).toEqual(none);
  });

  it('does not count for a version that has changed since', async () => {
    saas = await startSaas();
    const ana = saas.as(ANA);
    await saas.repositories.users.setMcpMetaConsent(await ana.userId(), {
      grantedAt: '2025-01-01T00:00:00.000Z',
      version: '2025-01',
    });
    expect((await ana.send('GET', '/api/mcp/consent')).json()).toMatchObject({
      isGranted: false,
      version: '2025-01',
    });
  });
});
