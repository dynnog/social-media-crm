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
    await createRepositories(connection.db).accounts.setStatus(connectedAccountId, 'active');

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

it('answers unknown routes with a structured 404', async () => {
  expect(expectError(await app.inject('/nope?code=secret'), 404)).toEqual({
    code: 'ROUTE_NOT_FOUND',
    message: 'No route for GET /nope',
  });
});
