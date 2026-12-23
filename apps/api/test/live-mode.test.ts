import {
  createTokenVault,
  HttpNetworkError,
  OAuthFailedError,
  stableId,
  VaultError,
  type OAuthClientConfig,
  type OAuthProvider,
  type Repositories,
} from '@social-crm/core';
import {
  createRepositories,
  ensureLocalUser,
  openLocalDatabase,
  schema,
  SEED_USER_ID,
  type DatabaseConnection,
} from '@social-crm/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeHttp,
  type FakeReply,
  type SeenRequest,
} from '../../../packages/core/test/support/fake-http.js';
import { readConfig } from '../src/config.js';
import { DEFAULT_BRIEFING_SCHEDULE } from '../src/index.js';
import { createRuntime } from '../src/runtime.js';
import { buildServer } from '../src/server.js';
import { createCredentialStore } from '../src/services/credential-store.js';
import type { ReadLimits } from '../src/services/x-budget.js';

const WEB = 'http://localhost:3000';
const vault = createTokenVault('ab'.repeat(32));
const client = (name: string): OAuthClientConfig => ({
  clientId: `${name}-id`,
  clientSecret: `${name}-SECRET-VALUE`,
  redirectUri: `http://localhost:4000/api/oauth/${name}/callback`,
});

let connection: DatabaseConnection;
let repositories: Repositories;
let now: Date;
let clock: () => Date;
let logged: string;
let answer: (request: SeenRequest) => FakeReply;
let requests: SeenRequest[];
let app: FastifyInstance;

async function startApp(
  options: {
    limits?: ReadLimits;
    oauth?: Record<string, OAuthClientConfig>;
    allowedOrigins?: string[];
  } = {},
) {
  const { http, requests: seen } = fakeHttp((request) => answer(request));
  requests = seen;
  const services = createRuntime({
    config: {
      platforms: {
        mode: 'live',
        vault,
        oauth: options.oauth ?? { meta: client('meta'), threads: client('threads'), x: client('x') },
      },
      xReadLimits: options.limits ?? { perSync: 1_000, perDay: 1_000 },
      watchlistWindowDays: 3,
      ai: { provider: 'mock', isConfigured: false },
      briefingSchedule: DEFAULT_BRIEFING_SCHEDULE,
    },
    repositories,
    http,
    aiHttp: http,
    now: clock,
    sleep: async () => {},
    reportError: (error) => app.log.error({ err: error }, 'Background work failed'),
  });
  app = await buildServer({
    services,
    userId: SEED_USER_ID,
    allowedOrigins: options.allowedOrigins ?? [WEB],
    callbackHosts: ['tunnel.example'],
    log: { write: (line) => void (logged += line) },
  });
}

beforeAll(async () => {
  connection = await openLocalDatabase();
});
afterAll(() => connection.close());

beforeEach(async () => {
  // Everything else belongs to a user and is deleted along with them.
  await connection.db.delete(schema.users);
  await ensureLocalUser(connection.db);
  repositories = createRepositories(connection.db);
  now = new Date('2026-06-01T12:00:00.000Z');
  clock = () => now;
  logged = '';
  answer = () => ({ status: 500 });
  await startApp();
});
afterEach(async () => {
  await app.close();
  // Whatever a test did, nothing secret may have been logged.
  expect(logged).not.toMatch(/SECRET-VALUE|ACCESS-|REFRESH-|the-code/);
});

const accountRow = async (platform: 'x' | 'instagram' | 'facebook' | 'threads') => {
  const rows = await connection.db.select().from(schema.connectedAccounts);
  return rows.find((row) => row.platform === platform);
};

/** Plays the platform's side of an X login. */
const xLogin = ({ path }: SeenRequest): FakeReply => {
  if (path.endsWith('/oauth2/token')) {
    return { body: { access_token: 'ACCESS-1', refresh_token: 'REFRESH-1', expires_in: 7200 } };
  }
  if (path.endsWith('/users/me')) {
    return { body: { data: { id: '1000', username: 'me', name: 'Me' } } };
  }
  return { status: 500 };
};

async function startLogin(platform: string): Promise<URL> {
  const response = await app.inject(`/api/oauth/${platform}/start`);
  expect(response.statusCode).toBe(302);
  return new URL(response.headers.location ?? '');
}

async function connectX(): Promise<string> {
  answer = xLogin;
  const state = (await startLogin('x')).searchParams.get('state') ?? '';
  const response = await app.inject({
    url: '/api/oauth/x/callback',
    query: { state, code: 'the-code' },
  });
  expect(response.statusCode).toBe(302);
  requests.length = 0;
  return stableId('account', 'x', '1000');
}

describe('GET /api/config/capabilities', () => {
  it('reports the mode and logins, and nothing else', async () => {
    await app.close();
    await startApp({ oauth: { x: client('x') } });
    const response = await app.inject('/api/config/capabilities');
    expect(response.json()).toEqual({
      adapterMode: 'live',
      aiProvider: 'mock',
      aiConfigured: false,
      briefingScheduleEnabled: false,
      oauthEnabled: { meta: false, threads: false, x: true },
    });
    const start = await app.inject('/api/oauth/meta/start');
    expect(start.statusCode).toBe(409);
    expect(start.json()).toMatchObject({ error: { code: 'OAUTH_NOT_CONFIGURED' } });
  });
});

describe('connecting an account', () => {
  it('starts with a fresh state and PKCE challenge, storing neither in the clear', async () => {
    const [first, second] = [await startLogin('x'), await startLogin('x')];
    const state = first.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(state).not.toBe(second.searchParams.get('state'));
    expect(first.searchParams.get('code_challenge_method')).toBe('S256');

    const rows = await connection.db.select().from(schema.oauthStates);
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(state);
    expect(rows[0]?.encryptedCodeVerifier).toMatch(/^v1\./);
  });

  it('stores encrypted tokens and returns to the web app', async () => {
    answer = xLogin;
    const state = (await startLogin('x')).searchParams.get('state') ?? '';
    const response = await app.inject({
      url: '/api/oauth/x/callback',
      query: { state, code: 'the-code' },
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`${WEB}/?login=connected`);

    const row = await accountRow('x');
    expect(row).toMatchObject({ handle: 'me', status: 'active', platformAccountId: '1000' });
    expect(row?.encryptedAccessToken).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toMatch(/ACCESS-1|REFRESH-1/);
    expect(await vault.decrypt(row?.encryptedAccessToken ?? '', 'x:1000:access')).toBe('ACCESS-1');
    expect(await vault.decrypt(row?.encryptedRefreshToken ?? '', 'x:1000:refresh')).toBe('REFRESH-1');

    const accounts = await app.inject('/api/accounts');
    expect(accounts.body).not.toMatch(/ACCESS|v1\.|encrypted/i);
  });

  it.each([
    ['is missing', () => ({ code: 'the-code' })],
    ['was not issued here', () => ({ code: 'the-code', state: 'made-up' })],
    ['has expired', (state: string) => {
      now = new Date(now.getTime() + 10 * 60_000);
      return { code: 'the-code', state };
    }],
  ])('rejects a callback whose state %s', async (_name, makeQuery) => {
    answer = xLogin;
    const state = (await startLogin('x')).searchParams.get('state') ?? '';
    const query: Record<string, string> = makeQuery(state);
    const response = await app.inject({ url: '/api/oauth/x/callback', query });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'OAUTH_STATE_INVALID' } });
    expect(requests).toHaveLength(0);
    expect(await accountRow('x')).toBeUndefined();
  });

  it('accepts each state once, and only for the login it was issued for', async () => {
    answer = xLogin;
    const state = (await startLogin('x')).searchParams.get('state') ?? '';
    const query = { state, code: 'the-code' };
    expect((await app.inject({ url: '/api/oauth/x/callback', query })).statusCode).toBe(302);
    expect((await app.inject({ url: '/api/oauth/x/callback', query })).statusCode).toBe(400);

    const other = (await startLogin('threads')).searchParams.get('state') ?? '';
    const crossed = { state: other, code: 'the-code' };
    expect((await app.inject({ url: '/api/oauth/x/callback', query: crossed })).statusCode).toBe(400);
  });

  it('returns to the web app when the user declines, storing nothing', async () => {
    const state = (await startLogin('x')).searchParams.get('state') ?? '';
    const response = await app.inject({
      url: '/api/oauth/x/callback',
      query: { state, error: 'access_denied' },
    });
    expect(response.headers.location).toBe(`${WEB}/?login=declined`);
    expect(requests).toHaveLength(0);
  });

  it('reports a refused or failed exchange without storing anything', async () => {
    for (const [status, expected] of [[400, 400], [503, 502]] as const) {
      answer = () => ({ status, body: { error: 'the-code ACCESS-1' } });
      const state = (await startLogin('x')).searchParams.get('state') ?? '';
      const query = { state, code: 'the-code' };
      const response = await app.inject({ url: '/api/oauth/x/callback', query });
      expect(response.statusCode).toBe(expected);
      expect(response.body).not.toMatch(/the-code|ACCESS/);
    }
    expect(await accountRow('x')).toBeUndefined();
  });

  it('connects a Page and its Instagram account in one login', async () => {
    answer = ({ path }) =>
      path.endsWith('/me/accounts')
        ? {
            body: {
              data: [
                { id: '1', name: 'Page', access_token: 'ACCESS-PAGE', instagram_business_account: { id: '10', username: 'ig' } },
              ],
            },
          }
        : { body: { access_token: 'ACCESS-USER', expires_in: 100 } };
    const state = (await startLogin('meta')).searchParams.get('state') ?? '';
    await app.inject({ url: '/api/oauth/meta/callback', query: { state, code: 'the-code' } });
    expect(await accountRow('facebook')).toMatchObject({ platformAccountId: '1' });
    const instagram = await accountRow('instagram');
    // Same token, but sealed separately for each account.
    expect(await vault.decrypt(instagram?.encryptedAccessToken ?? '', 'instagram:10:access')).toBe('ACCESS-PAGE');
  });
});

/** An X with `count` posts from the user and as many mentions, all by one fan. */
function xWithPosts(count: number, replies = 0) {
  const post = (id: number, author: string) => ({
    id: String(id),
    text: `Post ${id}`,
    author_id: author,
    created_at: '2026-06-01T10:00:00.000Z',
    public_metrics: { reply_count: replies, like_count: 1 },
  });
  const fan = { id: '2000', username: 'fan', name: 'Fan' };
  return ({ path, params }: SeenRequest): FakeReply => {
    const size = Number(params['max_results']);
    const page = (first: number, author: string) => {
      const start = Number(params['pagination_token'] ?? 0);
      const since = Number(params['since_id'] ?? 0);
      const all = Array.from({ length: count }, (_, index) => first + count - index).filter((id) => id > since);
      const end = start + size;
      return {
        data: all.slice(start, end).map((id) => post(id, author)),
        ...(all.length > start && author === fan.id && { includes: { users: [fan] } }),
        meta: end < all.length ? { next_token: String(end) } : {},
      };
    };
    if (path.endsWith('/1000/tweets')) return { body: page(100, '1000') };
    if (path.endsWith('/1000/mentions')) return { body: page(500, fan.id) };
    if (path.endsWith('/search/recent')) {
      return {
        body: {
          data: Array.from({ length: replies }, (_, index) => post(9_000 + index, fan.id)),
          includes: { users: [fan] },
        },
      };
    }
    return { status: 404 };
  };
}

const sync = async (body: object = {}) => {
  const response = await app.inject({ method: 'POST', url: '/api/sync', payload: body });
  expect(response.statusCode).toBe(200);
  return response.json<Record<string, unknown> & { accounts: Record<string, unknown>[] }>();
};
const day = () => ({ userId: SEED_USER_ID, platform: 'x' as const, day: now.toISOString().slice(0, 10) });
const feedSize = async () =>
  (await app.inject('/api/feed?limit=100')).json<{ items: unknown[] }>().items.length;

describe('POST /api/sync', () => {
  it('stores posts, comments and metrics, then only reads what is new', async () => {
    const id = await connectX();
    answer = xWithPosts(5, 2);
    expect(await sync()).toEqual({
      accounts: [
        { connectedAccountId: id, status: 'ok', newPosts: 10, newComments: 20, message: null },
      ],
      newPosts: 10,
      newComments: 20,
      budgetLimited: false,
    });
    const feed = (await app.inject('/api/feed?limit=1')).json<{ items: object[] }>();
    expect(feed.items[0]).toMatchObject({ commentCount: 2, metrics: { likes: 1 } });
    // The feed is served from the database.
    const calls = requests.length;
    expect(await feedSize()).toBe(10);
    expect(requests).toHaveLength(calls);

    requests.length = 0;
    expect(await sync()).toMatchObject({ newPosts: 0, newComments: 0 });
    // Unchanged reply counts mean the threads are not read, or paid for, again.
    expect(requests.map(({ path }) => path.split('/').at(-1))).toEqual(['tweets', 'mentions']);
    expect(requests[1]?.params['since_id']).toBe('505');
  });

  it('stops at the limit per sync, keeping what was read', async () => {
    await app.close();
    await startApp({ limits: { perSync: 30, perDay: 1_000 } });
    await connectX();
    answer = xWithPosts(50);
    const report = await sync();
    expect(report).toMatchObject({ budgetLimited: true, accounts: [{ status: 'budget_limited' }] });
    const reads = await repositories.usage.get(day());
    expect(reads).toBeLessThanOrEqual(30);
    expect(await feedSize()).toBe(report['newPosts']);
    expect(report['newPosts']).toBeGreaterThan(20);
    expect((await app.inject('/api/accounts')).json()).toMatchObject({
      items: [{ status: 'active', lastSync: { status: 'budget_limited' } }],
    });
  });

  it('stops at the limit per day, across syncs and restarts, until the next day', async () => {
    const limits = { perSync: 1_000, perDay: 40 };
    await app.close();
    await startApp({ limits });
    await connectX();
    answer = xWithPosts(50);
    expect(await sync()).toMatchObject({ budgetLimited: true });
    expect(await repositories.usage.get(day())).toBeLessThanOrEqual(40);

    await app.close();
    await startApp({ limits });
    // A little may be left over, but never enough to pass the cap.
    expect(await sync()).toMatchObject({ budgetLimited: true });
    expect(await repositories.usage.get(day())).toBeLessThanOrEqual(40);
    requests.length = 0;
    await sync();
    expect(requests.filter(({ path }) => path.includes('/users/1000/'))).toHaveLength(0);

    now = new Date('2026-06-02T00:00:00.000Z');
    answer = (request) => (request.path.endsWith('/oauth2/token') ? xLogin(request) : xWithPosts(50)(request));
    await sync();
    expect(await repositories.usage.get(day())).toBeGreaterThan(0);
  });

  it('comes back for mentions that an interrupted sync did not reach', async () => {
    await app.close();
    await startApp({ limits: { perSync: 45, perDay: 10_000 } });
    await connectX();
    answer = xWithPosts(30);
    expect(await sync()).toMatchObject({ budgetLimited: true });
    requests.length = 0;
    await sync();
    const mentions = requests.find(({ path }) => path.endsWith('/mentions'));
    expect(mentions?.params).not.toHaveProperty('since_id');
  });

  it('reads threads again next time if that part was interrupted', async () => {
    await connectX();
    const complete = xWithPosts(1, 2);
    answer = (request) =>
      request.path.endsWith('/search/recent') ? { status: 429 } : complete(request);
    expect(await sync()).toMatchObject({ newComments: 0, accounts: [{ status: 'rate_limited' }] });
    answer = complete;
    expect(await sync()).toMatchObject({ newComments: 4, accounts: [{ status: 'ok' }] });
  });

  it.each([
    [{ status: 401 }, 'auth_expired', false, 'expired'],
    [{ status: 429, headers: { 'retry-after': '60' } }, 'rate_limited', false, 'active'],
    [{ status: 402 }, 'budget_limited', true, 'active'],
    [{ status: 503 }, 'failed', false, 'active'],
  ] as const)('reports %j as %s', async (reply, status, budgetLimited, accountStatus) => {
    const id = await connectX();
    answer = () => reply;
    expect(await sync({ connectedAccountId: id })).toMatchObject({
      budgetLimited,
      accounts: [{ connectedAccountId: id, status, message: expect.any(String) as string }],
    });
    expect((await accountRow('x'))?.status).toBe(accountStatus);
  });

  it('skips accounts that need reconnecting, until they are reconnected', async () => {
    const id = await connectX();
    await repositories.accounts.setStatus(id, 'expired');
    requests.length = 0;
    expect(await sync()).toMatchObject({ accounts: [{ status: 'auth_expired' }] });
    expect(requests).toHaveLength(0);
    await connectX();
    answer = xWithPosts(1);
    expect(await sync()).toMatchObject({ accounts: [{ status: 'ok' }] });
  });

  it('returns 404 for an unknown account and refuses to run twice at once', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/sync',
      payload: { connectedAccountId: stableId('account', 'none') },
    });
    expect(missing.statusCode).toBe(404);

    await connectX();
    answer = xWithPosts(1);
    const both = await Promise.all([
      app.inject({ method: 'POST', url: '/api/sync' }),
      app.inject({ method: 'POST', url: '/api/sync' }),
    ]);
    expect(both.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  });
});

describe('importing from X', () => {
  const people = Array.from({ length: 5 }, (_, index) => ({
    id: String(index),
    username: `person${index}`,
    name: `Person ${index}`,
  }));
  const importFollowing = async (connectedAccountId: string) =>
    app.inject({
      method: 'POST',
      url: '/api/contacts/import/x-following',
      payload: { connectedAccountId },
    });

  it('reads the official endpoint within the limits', async () => {
    await app.close();
    await startApp({ limits: { perSync: 100, perDay: 3 } });
    const id = await connectX();
    answer = ({ params }) => ({ body: { data: people.slice(0, Number(params['max_results'])) } });
    expect((await importFollowing(id)).json()).toEqual({
      imported: 3,
      skipped: 0,
      budgetLimited: true,
    });
    expect(requests.map(({ path }) => path)).toEqual(['api.x.com/2/users/1000/following']);
    expect(await repositories.usage.get(day())).toBe(3);
    // Nothing is left for today, so X is not even asked.
    expect((await importFollowing(id)).json()).toMatchObject({ imported: 0, budgetLimited: true });
    expect(requests).toHaveLength(1);
  });

  it('explains what to do about a login without the permission', async () => {
    const id = await connectX();
    answer = () => ({ status: 403, body: { title: 'Forbidden' } });
    const response = await importFollowing(id);
    expect(response.statusCode).toBe(502);
    expect(response.json<{ error: { message: string } }>().error.message).toMatch(/^Reconnect this X/);
    expect(await repositories.usage.get(day())).toBe(0);
  });
});

it('asks X only for recent posts by watched accounts', async () => {
  await connectX();
  await repositories.contacts.create({
    userId: SEED_USER_ID,
    displayName: 'Fan',
    notes: '',
    tags: ['watchlist'],
    handles: [{ platform: 'x', handle: 'fan' }],
    pipelineTrack: null,
    pipelineStage: null,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
  });
  answer = ({ path }) =>
    path.includes('/by/username/')
      ? { body: { data: { id: '2000', username: 'fan', name: 'Fan' } } }
      : { body: {} };
  await sync();
  const starts = requests.map(({ path, params }) => [path.split('/2/')[1], params['start_time']]);
  expect(starts).toEqual([
    ['users/1000/tweets', undefined],
    ['users/1000/mentions', undefined],
    ['users/by/username/fan', undefined],
    // Three days before the 1st of June, 12:00.
    ['users/2000/tweets', '2026-05-29T12:00:00Z'],
  ]);
});

describe('token renewal', () => {
  it('renews an expiring X token once, saving the new refresh token first', async () => {
    const id = await connectX();
    now = new Date(now.getTime() + 2 * 60 * 60_000);
    let renewals = 0;
    answer = (request) => {
      if (!request.path.endsWith('/oauth2/token')) return xWithPosts(1)(request);
      renewals += 1;
      expect(request.params['refresh_token']).toBe('REFRESH-1');
      return { body: { access_token: 'ACCESS-2', refresh_token: 'REFRESH-2', expires_in: 7200 } };
    };
    expect(await sync()).toMatchObject({ accounts: [{ status: 'ok' }] });
    expect(renewals).toBe(1);
    expect(requests.at(-1)?.headers?.['authorization']).toBe('Bearer ACCESS-2');
    const stored = await repositories.accounts.findCredentials(id);
    expect(await vault.decrypt(stored?.encryptedRefreshToken ?? '', 'x:1000:refresh')).toBe('REFRESH-2');
  });

  it('asks to reconnect when renewal is refused, but not when X is unreachable', async () => {
    await connectX();
    now = new Date(now.getTime() + 3 * 60 * 60_000);
    answer = () => {
      throw new HttpNetworkError('api.x.com');
    };
    expect(await sync()).toMatchObject({ accounts: [{ status: 'failed' }] });
    expect((await accountRow('x'))?.status).toBe('active');

    answer = () => ({ status: 400 });
    expect(await sync()).toMatchObject({ accounts: [{ status: 'auth_expired' }] });
    expect((await accountRow('x'))?.status).toBe('expired');
  });

  it('reports credentials sealed with another key instead of using them', async () => {
    const id = await connectX();
    const otherVault = createTokenVault('cd'.repeat(32));
    await repositories.accounts.saveCredentials(id, {
      encryptedAccessToken: await otherVault.encrypt('ACCESS-1', 'x:1000:access'),
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
    });
    expect(await sync()).toMatchObject({
      accounts: [{ status: 'failed', message: expect.stringContaining('TOKEN_ENCRYPTION_KEY') as string }],
    });
    expect(requests).toHaveLength(0);
  });
});

describe('CredentialStore', () => {
  const MINUTE = 60_000;
  /** The access token stored by `connectX` lasts 120 minutes and is renewed in the last five. */
  async function setUpStore(minutesLater: number, refresh: OAuthProvider['refresh']) {
    const id = await connectX();
    now = new Date(now.getTime() + minutesLater * MINUTE);
    const account = await repositories.accounts.find(SEED_USER_ID, id);
    if (!account) throw new Error('No account');
    const provider: OAuthProvider = {
      name: 'x',
      platforms: ['x'],
      authorizeUrl: () => '',
      connect: async () => [],
      refresh,
    };
    const store = createCredentialStore({
      accounts: repositories.accounts,
      vault,
      providers: [provider],
      now: clock,
    });
    return { id, account, store };
  }
  const renewed = async () => ({
    accessToken: 'ACCESS-2',
    refreshToken: 'REFRESH-2',
    expiresAt: new Date(now.getTime() + 120 * MINUTE).toISOString(),
  });

  it.each([
    ['still works', 117],
    ['has expired', 121],
  ])('reports renewed tokens it could not save while the old one %s', async (_name, minutes) => {
    const refresh = vi.fn(renewed);
    const { account, store } = await setUpStore(minutes, refresh);
    const databaseDown = new Error('database is down');
    vi.spyOn(repositories.accounts, 'saveCredentials').mockRejectedValueOnce(databaseDown);
    await expect(store.accessTokenFor(account)).rejects.toBe(databaseDown);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['still works', 117],
    ['has expired', 121],
  ])('reports an unreadable refresh token while the old one %s', async (_name, minutes) => {
    const refresh = vi.fn(renewed);
    const { id, account, store } = await setUpStore(minutes, refresh);
    const stored = await repositories.accounts.findCredentials(id);
    if (!stored) throw new Error('No credentials');
    const encryptedRefreshToken = await createTokenVault('cd'.repeat(32)).encrypt(
      'REFRESH-1',
      'x:1000:refresh',
    );
    await repositories.accounts.saveCredentials(id, { ...stored, encryptedRefreshToken });
    await expect(store.accessTokenFor(account)).rejects.toBeInstanceOf(VaultError);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps using a working token when the renewal itself fails', async () => {
    const { account, store } = await setUpStore(117, async () => {
      throw new OAuthFailedError("Couldn't reach X");
    });
    expect(await store.accessTokenFor(account)).toBe('ACCESS-1');
  });
});

it('replies through the live adapter, and refuses to repeat an unclear one', async () => {
  const connectedAccountId = await connectX();
  const read = xWithPosts(1);
  answer = read;
  await sync();
  const [post] = (await app.inject('/api/feed?feedSourceType=owned')).json<{ items: { id: string }[] }>().items;
  const send = (key: string) =>
    app.inject({
      method: 'POST',
      url: `/api/posts/${post?.id}/replies`,
      headers: { 'idempotency-key': key },
      payload: { connectedAccountId, body: 'Hi' },
    });
  const sent = () => requests.filter(({ method }) => method === 'POST').length;

  answer = () => ({ status: 201, body: { data: { id: '777' } } });
  expect((await send('one')).json()).toMatchObject({ platformCommentId: '777' });
  expect((await send('one')).json()).toMatchObject({ platformCommentId: '777' });
  expect(sent()).toBe(1);

  answer = () => {
    throw new HttpNetworkError('api.x.com');
  };
  for (const response of [await send('two'), await send('two')]) {
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: 'REPLY_OUTCOME_UNKNOWN', externalUrl: 'https://x.com/me/status/101' },
    });
  }
  expect(sent()).toBe(2);
  expect((await send('has space')).statusCode).toBe(400);
});

describe('requests from elsewhere', () => {
  it('only answers on localhost, except for login callbacks', async () => {
    const from = (host: string, url: string) => app.inject({ url, headers: { host } });
    expect((await from('evil.example', '/api/feed')).statusCode).toBe(403);
    expect((await from('tunnel.example', '/api/feed')).statusCode).toBe(403);
    expect((await from('tunnel.example', '/api/oauth/x/start')).statusCode).toBe(403);
    expect((await from('evil.example', '/api/oauth/x/callback')).statusCode).toBe(403);
    // Reaches the handler, which rejects the missing state.
    expect((await from('tunnel.example', '/api/oauth/x/callback')).statusCode).toBe(400);
    for (const host of ['localhost:4000', '127.0.0.1:4000', '[::1]:4000']) {
      expect((await from(host, '/health')).statusCode).toBe(200);
    }
  });

  it('does not let another site trigger a sync', async () => {
    const post = (origin: string) =>
      app.inject({ method: 'POST', url: '/api/sync', headers: { origin } });
    expect((await post('https://evil.example')).statusCode).toBe(403);
    expect((await post(WEB)).statusCode).toBe(200);
  });
});

it('accepts WEB_ORIGINS with a trailing slash, for requests and login redirects', async () => {
  const { allowedOrigins } = readConfig({ WEB_ORIGINS: `${WEB}/` });
  await app.close();
  await startApp({ allowedOrigins });
  const response = await app.inject({ method: 'POST', url: '/api/sync', headers: { origin: WEB } });
  expect(response.statusCode).toBe(200);
  expect(response.headers['access-control-allow-origin']).toBe(WEB);

  const state = (await startLogin('x')).searchParams.get('state') ?? '';
  const query = { state, error: 'access_denied' };
  const callback = await app.inject({ url: '/api/oauth/x/callback', query });
  expect(callback.headers.location).toBe(`${WEB}/?login=declined`);
});

it('logs a failed sync without the thrown value, even if that is not an Error', async () => {
  await connectX();
  answer = xWithPosts(1);
  vi.spyOn(repositories.posts, 'saveMany').mockRejectedValueOnce('token ACCESS-1');
  expect(await sync()).toMatchObject({ accounts: [{ status: 'failed' }] });
  expect(logged).toContain('Background work failed');
});

it('logs failures without credentials', async () => {
  answer = () => ({ status: 503 });
  const state = (await startLogin('x')).searchParams.get('state') ?? '';
  await app.inject({ url: '/api/oauth/x/callback', query: { state, code: 'the-code' } });
  expect(logged).toContain('/api/oauth/x/callback');
  expect(logged).toContain('OAuthFailedError');
  expect(logged).not.toContain(state);
});
