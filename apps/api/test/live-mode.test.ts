import {
  createTokenVault,
  HttpNetworkError,
  OAuthFailedError,
  stableId,
  VaultError,
  type OAuthClientConfig,
  type OAuthProvider,
  type NewContact,
  type Repositories,
  usageOverviewSchema,
  X_COSTS,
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
import { DEFAULT_BRIEFING_SCHEDULE, DEFAULT_QUOTAS, type Quotas } from '../src/index.js';
import { createRuntime } from '../src/runtime.js';
import { buildServer } from '../src/server.js';
import { createCredentialStore } from '../src/services/credential-store.js';

const WEB = 'http://localhost:3000';
const usd = (dollars: number) => Math.round(dollars * 1_000_000);
const HOUR_MS = 3_600_000;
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
    quotas?: Partial<Quotas>;
    oauth?: Record<string, OAuthClientConfig>;
    allowedOrigins?: string[];
  } = {},
) {
  const { http, requests: seen } = fakeHttp((request) => answer(request));
  requests = seen;
  const services = createRuntime({
    config: {
      auth: { mode: 'local' },
      billing: { provider: 'mock' },
      allowedOrigins: [WEB],
      platforms: {
        mode: 'live',
        vault,
        oauth: options.oauth ?? { meta: client('meta'), threads: client('threads'), x: client('x') },
      },
      quotas: { ...DEFAULT_QUOTAS, xSpend: { perSync: usd(1_000), perMonth: usd(1_000) }, ...options.quotas },
      xProfileCacheDays: 7,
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
  // Shared by all users, so it stays when they go.
  await connection.db.delete(schema.platformProfileCache);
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
    expect(await vault.decrypt(row?.encryptedAccessToken ?? '', `${SEED_USER_ID}:x:1000:access`)).toBe('ACCESS-1');
    expect(await vault.decrypt(row?.encryptedRefreshToken ?? '', `${SEED_USER_ID}:x:1000:refresh`)).toBe('REFRESH-1');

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
    expect(await vault.decrypt(instagram?.encryptedAccessToken ?? '', `${SEED_USER_ID}:instagram:10:access`)).toBe('ACCESS-PAGE');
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
        meta: end < all.length ? { next_token: String(end) } : {},
      };
    };
    if (path.endsWith('/1000/tweets')) return { body: page(100, '1000') };
    if (path.endsWith('/1000/mentions')) return { body: page(500, fan.id) };
    if (path.endsWith('/search/recent')) {
      const thread = Array.from({ length: replies }, (_, index) => post(9_000 + index, fan.id));
      return { body: { data: thread } };
    }
    if (path.endsWith('/2/users')) return { body: { data: [fan] } };
    if (path.endsWith('/2/tweets')) {
      const ids = String(params['ids']).split(',');
      return { body: { data: ids.map((id) => post(Number(id), '1000')) } };
    }
    if (path.endsWith('/by/username/fan')) return { body: { data: fan } };
    if (path.endsWith('/2000/tweets')) return { body: page(900, fan.id) };
    return { status: 404 };
  };
}

const sync = async (body: object = {}) => {
  const response = await app.inject({ method: 'POST', url: '/api/sync', payload: body });
  expect(response.statusCode).toBe(200);
  return response.json<Record<string, unknown> & { accounts: Record<string, unknown>[] }>();
};
const spent = () =>
  repositories.usage.get({
    userId: SEED_USER_ID,
    meter: 'x_spend',
    accountId: stableId('account', 'x', '1000'),
    period: now.toISOString().slice(0, 7),
  });
const paths = () => requests.map(({ path }) => path.split('/2/')[1]);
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
    expect(requests.map(({ params }) => params['since_id'])).toEqual(['105', '505']);
  });

  it('stops at the limit per sync, keeping what was read', async () => {
    await app.close();
    await startApp({ quotas: { xSpend: { perSync: usd(0.25), perMonth: usd(1_000) } } });
    await connectX();
    answer = xWithPosts(50);
    const report = await sync();
    expect(report).toMatchObject({ budgetLimited: true, accounts: [{ status: 'budget_limited' }] });
    expect(await spent()).toBeLessThanOrEqual(usd(0.25));
    expect(await feedSize()).toBe(report['newPosts']);
    expect(report['newPosts']).toBeGreaterThan(20);
    expect((await app.inject('/api/accounts')).json()).toMatchObject({
      items: [{ status: 'active', lastSync: { status: 'budget_limited' } }],
    });
  });

  it('never passes the limit for the month, across syncs and restarts, until the next month', async () => {
    const quotas = { xSpend: { perSync: usd(1_000), perMonth: usd(0.25) } };
    await app.close();
    await startApp({ quotas });
    await connectX();
    answer = xWithPosts(50);
    for (let round = 0; round < 5; round += 1) {
      expect(await sync()).toMatchObject({ budgetLimited: true });
      expect(await spent()).toBeLessThanOrEqual(usd(0.25));
      await app.close();
      await startApp({ quotas });
      // The login has to be renewed on later days.
      now = new Date(now.getTime() + 24 * HOUR_MS);
      answer = (request) =>
        request.path.endsWith('/oauth2/token') ? xLogin(request) : xWithPosts(50)(request);
    }
    const inJune = await spent();
    expect(inJune).toBeGreaterThan(usd(0.2));

    now = new Date('2026-07-01T00:00:00.000Z');
    expect(await spent()).toBe(0);
    await sync();
    expect(await spent()).toBeGreaterThan(0);
  });

  it('with five cents left, reads what fits and stops without an error', async () => {
    await app.close();
    await startApp({ quotas: { xSpend: { perSync: usd(1), perMonth: usd(0.05) } } });
    await connectX();
    answer = xWithPosts(3);
    expect(await sync()).toMatchObject({ newPosts: 3, budgetLimited: true });
    // There is room for ten posts. Three came, and what is left is too little for mentions.
    expect(paths()).toEqual(['users/1000/tweets']);
    expect(requests[0]?.params['max_results']).toBe('10');
    expect(await spent()).toBe(3 * X_COSTS.post);
    expect(await feedSize()).toBe(3);
  });

  it('comes back for mentions that an interrupted sync did not reach', async () => {
    await app.close();
    await startApp({ quotas: { xSpend: { perSync: usd(0.25), perMonth: usd(1_000) } } });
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
    await repositories.accounts.setStatus(SEED_USER_ID, id, 'expired');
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
    await startApp({ quotas: { xSpend: { perSync: usd(1), perMonth: usd(0.03) } } });
    const id = await connectX();
    answer = ({ params }) => ({ body: { data: people.slice(0, Number(params['max_results'])) } });
    expect((await importFollowing(id)).json()).toEqual({
      imported: 3,
      skipped: 0,
      overLimit: 0,
      budgetLimited: true,
    });
    expect(requests.map(({ path }) => path)).toEqual(['api.x.com/2/users/1000/following']);
    expect(await spent()).toBe(3 * X_COSTS.user);
    // Once a month, so X is not even asked.
    expect((await importFollowing(id)).json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } });
    expect(requests).toHaveLength(1);
  });

  it('explains what to do about a login without the permission', async () => {
    const id = await connectX();
    answer = () => ({ status: 403, body: { title: 'Forbidden' } });
    const response = await importFollowing(id);
    expect(response.statusCode).toBe(502);
    expect(response.json<{ error: { message: string } }>().error.message).toMatch(/^Reconnect this X/);
    expect(await spent()).toBe(0);
    // It can be done again after reconnecting.
    answer = () => ({ body: { data: people } });
    expect((await importFollowing(id)).json()).toMatchObject({ imported: 5 });
  });
});

const watch = (handle: string, fields: Partial<NewContact> = {}) =>
  repositories.contacts.create({
    userId: SEED_USER_ID,
    displayName: handle,
    notes: '',
    tags: ['watchlist'],
    handles: [{ platform: 'x', handle }],
    pipelineTrack: null,
    pipelineStage: null,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
    ...fields,
  });

describe('watched X accounts', () => {
  it('are read for recent posts only, and looked up once, even after a restart', async () => {
    await connectX();
    await watch('fan');
    answer = xWithPosts(0);
    await sync();
    const starts = requests.map(({ path, params }) => [path.split('/2/')[1], params['start_time']]);
    expect(starts).toEqual([
      ['users/1000/tweets', undefined],
      ['users/1000/mentions', undefined],
      ['users/by/username/fan', undefined],
      // Three days before the 1st of June, 12:00.
      ['users/2000/tweets', '2026-05-29T12:00:00Z'],
    ]);
    expect(await spent()).toBe(X_COSTS.user);

    // Makes a new adapter on the same database.
    await app.close();
    await startApp();
    await sync();
    expect(paths()).toEqual(['users/1000/tweets', 'users/1000/mentions', 'users/2000/tweets']);
    expect(await spent()).toBe(X_COSTS.user);
  });

  it('are read up to the limit, and the user is told about the rest', async () => {
    const id = await connectX();
    const handles = Array.from({ length: 27 }, (_, index) => `person_${index + 10}`);
    for (const handle of handles) await watch(handle);
    answer = (request) => {
      const [, handle] = /by\/username\/(\w+)$/.exec(request.path) ?? [];
      if (handle) return { body: { data: { id: `7${handle.slice(-2)}`, username: handle, name: handle } } };
      return /\/7\d\d\/tweets$/.test(request.path) ? { body: {} } : xWithPosts(0)(request);
    };
    expect(await sync()).toMatchObject({
      budgetLimited: false,
      accounts: [{ connectedAccountId: id, status: 'ok', message: expect.stringMatching(/27 .*25/) as string }],
    });
    const read = paths().flatMap((path) => /^users\/by\/username\/(.*)$/.exec(path ?? '')?.[1] ?? []);
    expect(read).toEqual(handles.slice(0, 25));
    const { x } = usageOverviewSchema.parse((await app.inject('/api/usage')).json());
    expect(x).toMatchObject({ watched: 27, watchedLimit: 25 });

    // Those on other platforms do not count.
    await repositories.contacts.delete(SEED_USER_ID, (await watch('zoe')).id);
    for (const handle of handles.slice(0, 2)) {
      const contact = await repositories.contacts.findByHandle(SEED_USER_ID, { platform: 'x', handle });
      await repositories.contacts.delete(SEED_USER_ID, contact?.id ?? '');
    }
    await watch('elsewhere', { handles: [{ platform: 'instagram', handle: 'elsewhere' }] });
    expect(await sync()).toMatchObject({ accounts: [{ status: 'ok', message: null }] });
  });
});

describe('what reading X costs', () => {
  const later = (hours: number) => {
    now = new Date(now.getTime() + hours * HOUR_MS);
    const read = answer;
    answer = (request) => (request.path.endsWith('/oauth2/token') ? xLogin(request) : read(request));
  };
  /** What one sync asks for and spends, without logging in again. */
  const cost = async () => {
    const before = await spent();
    requests.length = 0;
    await sync();
    return {
      paths: paths().filter((path) => !path?.startsWith('oauth2')),
      spent: (await spent()) - before,
    };
  };

  it('is nothing for a quiet account, whose posts are never read twice', async () => {
    await connectX();
    answer = xWithPosts(5);
    expect(await cost()).toEqual({
      paths: ['users/1000/tweets', 'users/1000/mentions', 'users'],
      spent: 10 * X_COSTS.post + X_COSTS.user,
    });
    for (let round = 0; round < 3; round += 1) {
      expect(await cost()).toEqual({ paths: ['users/1000/tweets', 'users/1000/mentions'], spent: 0 });
      expect(requests[0]?.params['since_id']).toBe('105');
    }
    // A week later they are too old to look at again.
    later(7 * 24);
    expect(await cost()).toEqual({ paths: ['users/1000/tweets', 'users/1000/mentions'], spent: 0 });
  });

  it('finds new comments on recent posts by a few counts, twice a day at most', async () => {
    await connectX();
    answer = xWithPosts(8);
    await sync();
    later(11);
    expect((await cost()).spent).toBe(0);

    // Meanwhile, two comments on every post.
    answer = xWithPosts(8, 2);
    later(1.1);
    const { paths: asked, spent: price } = await cost();
    expect(asked.filter((path) => path === 'tweets')).toHaveLength(1);
    const counted = requests.find(({ path }) => path.endsWith('/2/tweets'))?.params['ids'];
    expect(String(counted).split(',')).toHaveLength(5);
    // Five counts, then two comments on each. Their author is known from the mentions.
    expect(asked.filter((path) => path === 'tweets/search/recent')).toHaveLength(5);
    expect(price).toBe((5 + 10) * X_COSTS.post);
    const page = (await app.inject('/api/feed?needsReply=true')).json<{ needsReplyCount: number }>();
    expect(page.needsReplyCount).toBe(5);

    // The other three follow with the next sync, and then there is nothing to do.
    expect((await cost()).spent).toBe((3 + 6) * X_COSTS.post);
    expect((await cost()).spent).toBe(0);
  });

  it('tries threads again that a refresh could not read', async () => {
    await connectX();
    answer = xWithPosts(1);
    await sync();
    later(13);
    const busy = xWithPosts(1, 2);
    answer = (request) =>
      request.path.endsWith('/oauth2/token')
        ? xLogin(request)
        : request.path.endsWith('/search/recent')
          ? { status: 429 }
          : busy(request);
    expect(await sync()).toMatchObject({ newComments: 0, accounts: [{ status: 'rate_limited' }] });
    answer = busy;
    expect(await sync()).toMatchObject({ newComments: 2, accounts: [{ status: 'ok' }] });
  });

  it('catches up on own posts since the last sync, further than one page', async () => {
    await connectX();
    answer = xWithPosts(1);
    await sync();
    answer = xWithPosts(46);
    const report = await sync();
    // 45 new posts and as many mentions.
    expect(report['newPosts']).toBe(90);
  });

  it('counts for each account by itself, and is shown to the user', async () => {
    const id = await connectX();
    answer = xWithPosts(5);
    await sync();
    const overview = usageOverviewSchema.parse((await app.inject('/api/usage')).json());
    expect(overview).toEqual({
      monthEndsAt: '2026-07-01T00:00:00.000Z',
      x: {
        accounts: [{ connectedAccountId: id, spentCents: 6, followingImported: false }],
        capCents: 100_000,
        watched: 0,
        watchedLimit: 25,
        replyLinksAllowed: false,
      },
      connectedAccounts: { limit: null, used: 1 },
      contacts: { limit: null, used: 0 },
      watchedContacts: { limit: null, used: 0 },
      manualBriefings: { limit: 1, left: 1 },
      aiDrafts: { limit: 100, left: 100 },
    });
  });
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
    const stored = await repositories.accounts.findCredentials(SEED_USER_ID, id);
    expect(await vault.decrypt(stored?.encryptedRefreshToken ?? '', `${SEED_USER_ID}:x:1000:refresh`)).toBe('REFRESH-2');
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
    await repositories.accounts.saveCredentials(SEED_USER_ID, id, {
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
      acceptsTokensWithoutOwner: true,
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
    const stored = await repositories.accounts.findCredentials(SEED_USER_ID, id);
    if (!stored) throw new Error('No credentials');
    const encryptedRefreshToken = await createTokenVault('cd'.repeat(32)).encrypt(
      'REFRESH-1',
      'x:1000:refresh',
    );
    await repositories.accounts.saveCredentials(SEED_USER_ID, id, { ...stored, encryptedRefreshToken });
    await expect(store.accessTokenFor(account)).rejects.toBeInstanceOf(VaultError);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('still opens tokens from before they said whose they are, but only where there is one user', async () => {
    const { id, account, store } = await setUpStore(0, renewed);
    const old = {
      encryptedAccessToken: await vault.encrypt('ACCESS-OLD', 'x:1000:access'),
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
    };
    await repositories.accounts.saveCredentials(SEED_USER_ID, id, old);
    expect(await store.accessTokenFor(account)).toBe('ACCESS-OLD');

    const strict = createCredentialStore({
      accounts: repositories.accounts,
      vault,
      providers: [],
      acceptsTokensWithoutOwner: false,
      now: clock,
    });
    await expect(strict.accessTokenFor(account)).rejects.toBeInstanceOf(VaultError);
    // Copied from somebody else's account, it opens nowhere.
    const stranger = { ...account, userId: stableId('user', 'stranger') };
    const theirs = await store.seal(stranger, { accessToken: 'ACCESS-X', refreshToken: null, expiresAt: null });
    await repositories.accounts.saveCredentials(SEED_USER_ID, id, theirs);
    await expect(store.accessTokenFor(account)).rejects.toBeInstanceOf(VaultError);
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

describe('replies on X', () => {
  const setUp = async (quotas: Partial<Quotas> = {}) => {
    await app.close();
    await startApp({ quotas });
    const connectedAccountId = await connectX();
    answer = xWithPosts(1);
    await sync();
    const { items } = (await app.inject('/api/feed?feedSourceType=owned')).json<{ items: { id: string }[] }>();
    requests.length = 0;
    answer = () => ({ status: 201, body: { data: { id: String(Math.random()) } } });
    const before = await spent();
    return {
      send: (body: string, key: string = crypto.randomUUID()) =>
        app.inject({
          method: 'POST',
          url: `/api/posts/${items[0]?.id}/replies`,
          headers: { 'idempotency-key': key },
          payload: { connectedAccountId, body },
        }),
      cost: async () => (await spent()) - before,
    };
  };

  it.each(['See https://example.com', 'http://t.co/abc', '[www.example.com](https://www.example.com)', 'example.com'])(
    'are refused with a link, before anything is recorded, sent or paid: %s',
    async (body) => {
      const { send, cost } = await setUp();
      const response = await send(body, 'with-link');
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({
        error: { code: 'REPLY_LINK_BLOCKED', message: expect.stringContaining('$0.20') as string },
      });
      expect(requests).toHaveLength(0);
      expect(await cost()).toBe(0);
      expect(await connection.db.select().from(schema.replyOutbox)).toHaveLength(0);
      // The same key still works for the reply without it.
      expect((await send('See my profile', 'with-link')).statusCode).toBe(201);
      expect(await cost()).toBe(X_COSTS.reply);
    },
  );

  it('may have links if the user allows them, at the price X can charge', async () => {
    const { send, cost } = await setUp({ xReplyLinks: true });
    expect((await send('See https://example.com')).statusCode).toBe(201);
    expect(await cost()).toBe(X_COSTS.replyWithLink);
  });

  it('stop at the limit for the month, and can be sent later', async () => {
    // The sync reads one post, and then there is room for exactly two replies.
    const limit = X_COSTS.post + 2 * X_COSTS.reply;
    const { send, cost } = await setUp({ xSpend: { perSync: usd(1), perMonth: limit } });
    const three = await Promise.all([send('One', 'a'), send('Two', 'b'), send('Three', 'c')]);
    expect(three.map(({ statusCode }) => statusCode).sort()).toEqual([201, 201, 429]);
    expect(requests).toHaveLength(2);
    expect(await cost()).toBe(2 * X_COSTS.reply);

    const index = three.findIndex(({ statusCode }) => statusCode === 429);
    expect(three[index]?.json()).toMatchObject({ error: { code: 'SPEND_CAP_REACHED' } });
    now = new Date('2026-07-01T00:00:00.000Z');
    answer = (request) =>
      request.path.endsWith('/oauth2/token')
        ? xLogin(request)
        : { status: 201, body: { data: { id: 'later' } } };
    const again = await send(['One', 'Two', 'Three'][index] ?? '', ['a', 'b', 'c'][index]);
    expect(again.statusCode).toBe(201);
  });

  it('do not stop because of the limit per sync', async () => {
    const { send } = await setUp({ xSpend: { perSync: usd(0.1), perMonth: usd(5) } });
    for (let count = 0; count < 8; count += 1) expect((await send(`Hi ${count}`)).statusCode).toBe(201);
  });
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

it('lets replies on other platforms have links, and never charges them to X', async () => {
  const instagram = stableId('account', 'instagram', '10');
  await repositories.accounts.connect(
    {
      id: instagram,
      userId: SEED_USER_ID,
      platform: 'instagram',
      platformAccountId: '10',
      handle: 'ig',
      displayName: 'IG',
    },
    {
      encryptedAccessToken: await vault.encrypt('ACCESS-IG', 'instagram:10:access'),
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
    },
  );
  const postId = stableId('post', instagram, '55');
  await repositories.posts.saveMany(SEED_USER_ID, [
    {
      id: postId,
      connectedAccountId: instagram,
      platform: 'instagram',
      platformPostId: '55',
      feedSourceType: 'owned',
      replyCapability: 'inline_api',
      externalUrl: 'https://www.instagram.com/p/55',
      mediaType: 'image',
      mediaUrls: [],
      title: null,
      body: 'Hi',
      authorHandle: 'ig',
      authorDisplayName: 'IG',
      publishedAt: now.toISOString(),
    },
  ]);
  answer = () => ({ body: { id: '99' } });
  const response = await app.inject({
    method: 'POST',
    url: `/api/posts/${postId}/replies`,
    payload: { connectedAccountId: instagram, body: 'See https://example.com' },
  });
  expect(response.statusCode).toBe(201);
  expect(JSON.stringify(requests.map(({ params }) => params))).toContain('https://example.com');
  expect(await connection.db.select().from(schema.usageLedger)).toEqual([]);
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
