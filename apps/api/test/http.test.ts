import {
  accountOverviewSchema,
  apiErrorSchema,
  AuthExpiredError,
  buildXReplyIntentUrl,
  commentThreadSchema,
  createAdapterRegistry,
  feedPageSchema,
  MockMetaAdapter,
  MockXAdapter,
  RateLimitError,
  stableId,
  syncReportSchema,
  unifiedCommentSchema,
  type FeedPost,
  type FeedSourceType,
} from '@social-crm/core';
import {
  createRepositories,
  openLocalDatabase,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServices } from '../src/index.js';
import { buildServer } from '../src/server.js';

const ORIGIN = 'http://localhost:3000';
const x = new MockXAdapter();
let connection: DatabaseConnection;
let app: FastifyInstance;

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
  app = await buildServer({
    services: createServices({
      repositories: createRepositories(connection.db),
      adapters: createAdapterRegistry([new MockMetaAdapter(), x]),
    }),
    userId: SEED_USER_ID,
    allowedOrigins: [ORIGIN],
  });
});
afterAll(async () => {
  await app.close();
  await connection.close();
});

async function getFeed(query: Record<string, string> = {}) {
  const response = await app.inject({ url: '/api/feed', query });
  expect(response.statusCode).toBe(200);
  return feedPageSchema.parse(response.json());
}

async function findPost(accountId: string, source: FeedSourceType): Promise<FeedPost> {
  const { items } = await getFeed({ connectedAccountId: accountId, feedSourceType: source });
  const post = items[0];
  if (!post) throw new Error(`No ${source} post`);
  return post;
}

async function getThread(postId: string) {
  const response = await app.inject(`/api/posts/${postId}/comments`);
  expect(response.statusCode).toBe(200);
  return commentThreadSchema.parse(response.json());
}

const sendReply = (postId: string, payload: object) =>
  app.inject({ method: 'POST', url: `/api/posts/${postId}/replies`, payload });

/** Checks the status and that the body has the shape clients rely on. */
function expectError(response: { statusCode: number; json(): unknown }, status: number) {
  expect(response.statusCode).toBe(status);
  return apiErrorSchema.parse(response.json()).error;
}

it('GET /health', async () => {
  const response = await app.inject('/health');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

it('GET /api/accounts lists every account without tokens', async () => {
  const response = await app.inject('/api/accounts');
  expect(response.statusCode).toBe(200);
  const { items } = response.json<{ items: unknown[] }>();
  expect(items).toHaveLength(Object.keys(SEED_ACCOUNTS).length);
  // Strict, so an unexpected field such as a token fails the test.
  for (const item of items) accountOverviewSchema.strict().parse(item);
});

describe('GET /api/feed', () => {
  it('pages through the whole feed without repeats', async () => {
    const all = await getFeed({ limit: '100' });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof getFeed>> = await getFeed({
        limit: '5',
        ...(cursor ? { cursor } : {}),
      });
      expect(page.items.length).toBeLessThanOrEqual(5);
      seen.push(...page.items.map((post) => post.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.length).toBeGreaterThan(5);
    expect(seen).toEqual(all.items.map((post) => post.id));
  });

  it('filters by platform, account and source', async () => {
    const byPlatform = await getFeed({ platform: 'x' });
    expect(new Set(byPlatform.items.map((post) => post.platform))).toEqual(new Set(['x']));

    const accountId = SEED_ACCOUNTS.xBuilds.id;
    const byAccount = await getFeed({ connectedAccountId: accountId });
    expect(new Set(byAccount.items.map((post) => post.connectedAccountId))).toEqual(
      new Set([accountId]),
    );

    const combined = await getFeed({ platform: 'instagram', feedSourceType: 'mention' });
    expect(combined.items.length).toBeGreaterThan(0);
    expect(
      combined.items.every((p) => p.platform === 'instagram' && p.feedSourceType === 'mention'),
    ).toBe(true);

    expect(await getFeed({ platform: 'x', connectedAccountId: SEED_ACCOUNTS.threads.id })).toEqual({
      items: [],
      nextCursor: null,
      needsReplyCount: 0,
    });
  });

  it('includes comment counts and metrics', async () => {
    const post = await findPost(SEED_ACCOUNTS.instagramStudio.id, 'owned');
    expect(post.commentCount).toBe((await getThread(post.id)).items.length);
    expect(post.commentCount).toBeGreaterThan(0);
    expect(post.metrics?.likes).toBeGreaterThan(0);
  });

  it.each([
    ['cursor', { cursor: 'garbage' }, 'INVALID_CURSOR'],
    ['limit', { limit: 'many' }, 'VALIDATION_FAILED'],
    ['limit of zero', { limit: '0' }, 'VALIDATION_FAILED'],
    ['platform', { platform: 'myspace' }, 'VALIDATION_FAILED'],
    ['account id', { connectedAccountId: '1' }, 'VALIDATION_FAILED'],
  ])('rejects a bad %s', async (_name, query: Record<string, string>, code) => {
    expect(expectError(await app.inject({ url: '/api/feed', query }), 400).code).toBe(code);
  });
});

describe('GET /api/posts/:postId/comments', () => {
  it('returns the thread and how to reply', async () => {
    const owned = await findPost(SEED_ACCOUNTS.instagramMain.id, 'owned');
    const thread = await getThread(owned.id);
    expect(thread.items.length).toBeGreaterThan(0);
    expect(thread.reply).toEqual({
      capability: 'inline_api',
      connectedAccountId: SEED_ACCOUNTS.instagramMain.id,
      externalUrl: owned.externalUrl,
      manualReplyUrl: owned.externalUrl,
    });

    const watched = await findPost(SEED_ACCOUNTS.xMain.id, 'watchlist');
    expect((await getThread(watched.id)).reply).toMatchObject({
      capability: 'deep_link_only',
      manualReplyUrl: buildXReplyIntentUrl(watched.platformPostId),
    });
  });

  it('returns 404 for an unknown post and 400 for a malformed id', async () => {
    const missing = stableId('post', 'missing');
    const response = await app.inject(`/api/posts/${missing}/comments`);
    expect(expectError(response, 404).code).toBe('NOT_FOUND');
    expectError(await app.inject('/api/posts/nope/comments'), 400);
  });
});

describe('POST /api/posts/:postId/replies', () => {
  it.each([
    ['instagramMain', 'owned'],
    ['xMain', 'mention'],
  ] as const)('sends from %s to a %s post and persists', async (key, source) => {
    const account = SEED_ACCOUNTS[key];
    const post = await findPost(account.id, source);
    const response = await sendReply(post.id, {
      connectedAccountId: account.id,
      body: '  Thank you!  ',
    });

    expect(response.statusCode).toBe(201);
    const reply = unifiedCommentSchema.parse(response.json());
    expect(reply).toMatchObject({
      body: 'Thank you!',
      authorHandle: account.handle,
      isOwn: true,
    });
    expect((await getThread(post.id)).items).toContainEqual({ ...reply, contact: null });
    expect((await findPost(account.id, source)).commentCount).toBe(post.commentCount + 1);
  });

  it('can answer a specific comment', async () => {
    const account = SEED_ACCOUNTS.threads;
    const post = await findPost(account.id, 'owned');
    const parentCommentId = (await getThread(post.id)).items[0]?.id;
    const response = await sendReply(post.id, {
      connectedAccountId: account.id,
      parentCommentId,
      body: 'Yes',
    });
    expect(unifiedCommentSchema.parse(response.json()).parentCommentId).toBe(parentCommentId);
  });

  it.each(['instagramMain', 'facebookPage', 'threads', 'xMain'] as const)(
    'refuses watchlist posts on %s with 422 and the URL',
    async (key) => {
      const account = SEED_ACCOUNTS[key];
      const post = await findPost(account.id, 'watchlist');
      const response = await sendReply(post.id, { connectedAccountId: account.id, body: 'Hi' });
      expect(expectError(response, 422)).toMatchObject({
        code: 'REPLY_NOT_SUPPORTED',
        externalUrl: post.externalUrl,
        manualReplyUrl:
          post.platform === 'x' ? buildXReplyIntentUrl(post.platformPostId) : post.externalUrl,
      });
      expect((await findPost(account.id, 'watchlist')).commentCount).toBe(post.commentCount);
    },
  );

  it('rejects blank, missing and malformed bodies', async () => {
    const connectedAccountId = SEED_ACCOUNTS.xMain.id;
    const post = await findPost(connectedAccountId, 'owned');
    expectError(await sendReply(post.id, { connectedAccountId, body: ' \n ' }), 400);
    expectError(await sendReply(post.id, { connectedAccountId }), 400);
    const malformed = await app.inject({
      method: 'POST',
      url: `/api/posts/${post.id}/replies`,
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(expectError(malformed, 400).code).toBe('BAD_REQUEST');
  });

  it('rejects an account from another platform, or the wrong account on a Meta platform', async () => {
    const post = await findPost(SEED_ACCOUNTS.instagramMain.id, 'owned');
    const send = (connectedAccountId: string) =>
      sendReply(post.id, { connectedAccountId, body: 'Hi' });
    expect(expectError(await send(SEED_ACCOUNTS.xMain.id), 400).code).toBe('PLATFORM_MISMATCH');
    expectError(await send(SEED_ACCOUNTS.instagramStudio.id), 400);
    expect((await findPost(SEED_ACCOUNTS.instagramMain.id, 'owned')).commentCount).toBe(
      post.commentCount,
    );
  });

  it.each([
    ['a rate limit', new RateLimitError('x', 1_500), 429, 'RATE_LIMITED'],
    ['an expired login', new AuthExpiredError('x', SEED_ACCOUNTS.xMain.id), 409, 'AUTH_EXPIRED'],
    ['an unexpected error', new Error('secret detail'), 409, 'REPLY_OUTCOME_UNKNOWN'],
  ])('reports %s from the platform', async (_name, error, status, code) => {
    const connectedAccountId = SEED_ACCOUNTS.xMain.id;
    const post = await findPost(connectedAccountId, 'owned');
    vi.spyOn(x, 'postReply').mockRejectedValueOnce(error);
    const response = await sendReply(post.id, { connectedAccountId, body: 'Hi' });
    await createRepositories(connection.db).accounts.setStatus(SEED_USER_ID, connectedAccountId, 'active');

    expect(expectError(response, status).code).toBe(code);
    expect(response.body).not.toContain('secret detail');
    expect(response.headers['retry-after']).toBe(status === 429 ? '2' : undefined);
  });
});

describe('mock mode', () => {
  it('says so, and offers no logins', async () => {
    expect((await app.inject('/api/config/capabilities')).json()).toEqual({
      adapterMode: 'mock',
      aiProvider: 'mock',
      aiConfigured: false,
      briefingScheduleEnabled: false,
      oauthEnabled: { meta: false, threads: false, x: false },
    });
    expect(expectError(await app.inject('/api/oauth/x/start'), 409).code).toBe('OAUTH_NOT_CONFIGURED');
    expectError(await app.inject('/api/oauth/myspace/start'), 400);
  });

  it('syncs the demo accounts without changing the demo data', async () => {
    const before = await getFeed({ limit: '100' });
    const response = await app.inject({ method: 'POST', url: '/api/sync' });
    expect(response.statusCode).toBe(200);
    const report = syncReportSchema.parse(response.json());
    expect(report).toMatchObject({ newPosts: 0, newComments: 0, budgetLimited: false });
    expect(report.accounts.map((account) => account.status)).toEqual(Array(6).fill('ok'));
    expect(await getFeed({ limit: '100' })).toEqual(before);
  });
});

it('accepts the idempotency key as a header or in the body', async () => {
  const connectedAccountId = SEED_ACCOUNTS.xBuilds.id;
  const post = await findPost(connectedAccountId, 'owned');
  const reply = { connectedAccountId, body: 'Only once' };
  const viaBody = await sendReply(post.id, { ...reply, idempotencyKey: 'abc' });
  const viaHeader = await app.inject({
    method: 'POST',
    url: `/api/posts/${post.id}/replies`,
    headers: { 'idempotency-key': 'abc' },
    payload: reply,
  });
  expect(viaBody.statusCode).toBe(201);
  expect(viaHeader.json()).toEqual(viaBody.json());
  expect((await findPost(connectedAccountId, 'owned')).commentCount).toBe(post.commentCount + 1);
});

it('only lets the configured web origin read responses', async () => {
  const allowed = await app.inject({ url: '/health', headers: { origin: ORIGIN } });
  expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
  const other = await app.inject({ url: '/health', headers: { origin: 'https://evil.example' } });
  expect(other.headers['access-control-allow-origin']).toBeUndefined();
});

describe('requests from a phone', () => {
  const TOKEN = 'test-phone-0123456789-abcdefghijklm';
  const LAN = '192.168.1.20:4000';
  const PHONE = '192.168.1.77';
  const bearer = `Bearer ${TOKEN}`;
  const log = { write: vi.fn() };
  let open: FastifyInstance;

  beforeAll(async () => {
    const services = createServices({
      repositories: createRepositories(connection.db),
      adapters: createAdapterRegistry([new MockMetaAdapter(), x]),
    });
    const options = { services, userId: SEED_USER_ID, allowedOrigins: [ORIGIN], log };
    open = await buildServer({
      ...options,
      mobileToken: TOKEN,
      callbackHosts: ['tunnel.example'],
    });
  });
  afterAll(() => open.close());

  const ask = (
    headers: Record<string, string>,
    options: { method?: 'GET' | 'POST'; from?: string; url?: string; to?: FastifyInstance } = {},
  ) =>
    (options.to ?? open).inject({
      method: options.method ?? 'GET',
      url: options.url ?? '/api/accounts',
      remoteAddress: options.from ?? PHONE,
      headers,
    });

  it('are answered with the token, by whatever name the phone knows this computer', async () => {
    for (const host of [LAN, 'my-computer.local:4000', '10.0.2.2:4000', 'localhost:4000']) {
      expect((await ask({ host, authorization: bearer })).statusCode).toBe(200);
    }
    const sync = await ask({ host: LAN, authorization: bearer }, { method: 'POST', url: '/api/sync' });
    expect(sync.statusCode).toBe(200);
  });

  it.each([
    ['another token', `Bearer ${TOKEN.replace('p', 'q')}`],
    ['the start of it', `Bearer ${TOKEN.slice(0, -1)}`],
    ['a longer one', `Bearer ${TOKEN}x`],
    ['another scheme', `Basic ${TOKEN}`],
    ['nothing', ''],
  ])('are refused with %s, wherever they come from', async (_name, authorization) => {
    for (const from of [PHONE, '127.0.0.1']) {
      const response = await ask({ host: LAN, authorization }, { from });
      expect(expectError(response, 401).code).toBe('INVALID_TOKEN');
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.body).not.toContain(TOKEN.slice(0, 10));
    }
  });

  it('are refused without the token, even if they claim to be local', async () => {
    for (const host of [LAN, 'localhost:4000', '127.0.0.1:4000', 'tunnel.example']) {
      for (const url of ['/api/accounts', '/health', '/api/oauth/x/callback?code=a&state=b']) {
        expect(expectError(await ask({ host }, { url }), 401).code).toBe('TOKEN_REQUIRED');
      }
    }
    // An API without a token never answers other devices, whatever they send.
    const closed = await ask({ host: 'localhost', authorization: bearer }, { to: app });
    expect(expectError(closed, 401).code).toBe('TOKEN_REQUIRED');
  });

  it('cannot pass for this computer with the headers of a proxy', async () => {
    for (const name of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'x-client-ip']) {
      for (const claim of ['127.0.0.1', '::1', 'for=127.0.0.1;host=localhost']) {
        const headers = { host: 'localhost:4000', [name]: claim, 'x-forwarded-host': 'localhost' };
        expect(expectError(await ask(headers), 401).code).toBe('TOKEN_REQUIRED');
      }
    }
    // The other way round, the claims of a program on this computer change nothing either.
    const local = { host: 'localhost:4000', 'x-forwarded-for': PHONE, 'x-forwarded-host': 'evil.example' };
    expect((await ask(local, { from: '127.0.0.1' })).statusCode).toBe(200);
  });

  it('do not open the API to websites, not even with the token', async () => {
    const origin = 'https://evil.example';
    for (const from of [PHONE, '127.0.0.1']) {
      const attempts: Record<string, string>[] = [
        {},
        { authorization: bearer },
        { authorization: 'Bearer wrong' },
      ];
      for (const headers of attempts) {
        for (const host of [LAN, 'localhost:4000', 'evil.example']) {
          const response = await ask({ host, origin, ...headers }, { method: 'POST', url: '/api/sync', from });
          expect(expectError(response, 403).code).toBe('ORIGIN_NOT_ALLOWED');
        }
        const read = await ask({ host: 'evil.example', origin, ...headers }, { from });
        expect(expectError(read, 403).code).toBe('HOST_NOT_ALLOWED');
        expect(read.headers['access-control-allow-origin']).toBeUndefined();
      }
    }
    // The web app belongs on this computer.
    expectError(await ask({ host: LAN, origin: ORIGIN, authorization: bearer }), 403);
  });

  it('change nothing for programs on this computer', async () => {
    for (const from of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      expect((await ask({ host: 'localhost:4000' }, { from })).statusCode).toBe(200);
      const web = await ask({ host: 'localhost:4000', origin: ORIGIN }, { from, method: 'POST', url: '/api/sync' });
      expect(web.statusCode).toBe(200);
      const rebound = await ask({ host: 'evil.example' }, { from });
      expect(expectError(rebound, 403).code).toBe('HOST_NOT_ALLOWED');
      // A login coming back through a tunnel. Mock mode has none, so it gets that far and no further.
      const callback = await ask({ host: 'tunnel.example' }, { from, url: '/api/oauth/x/callback' });
      expect(expectError(callback, 409).code).not.toBe('HOST_NOT_ALLOWED');
    }
  });

  it('may come from the Android emulator without a token, if that is turned on', async () => {
    const host = '10.0.2.2:4000';
    const from = '127.0.0.1';
    expect(expectError(await ask({ host }, { from }), 403).code).toBe('HOST_NOT_ALLOWED');
    const emulator = await buildServer({
      services: createServices({
        repositories: createRepositories(connection.db),
        adapters: createAdapterRegistry([new MockMetaAdapter(), x]),
      }),
      userId: SEED_USER_ID,
      allowedOrigins: [ORIGIN],
      allowAndroidEmulator: true,
    });
    expect((await ask({ host }, { from, to: emulator })).statusCode).toBe(200);
    expectError(await ask({ host }, { to: emulator }), 401);
    const evil = { host, origin: 'https://evil.example' };
    expectError(await ask(evil, { from, to: emulator, method: 'POST', url: '/api/sync' }), 403);
    await emulator.close();
  });

  it('never put the token in the log', () => {
    expect(JSON.stringify(log.write.mock.calls)).not.toContain(TOKEN);
  });
});

it('answers unknown routes with a structured 404', async () => {
  expect(expectError(await app.inject('/nope?code=secret'), 404)).toEqual({
    code: 'ROUTE_NOT_FOUND',
    message: 'No route for GET /nope',
  });
});
