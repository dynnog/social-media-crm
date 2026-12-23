import {
  ConflictError,
  stableId,
  type ConnectedAccount,
  type Repositories,
  type UnifiedComment,
  type UnifiedPost,
} from '@social-crm/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRepositories,
  openLocalDatabase,
  schema,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '../src/index.js';

const NOW = '2026-06-01T12:00:00.000Z';
const LATER = '2026-06-01T12:10:00.000Z';
let connection: DatabaseConnection;
let repositories: Repositories;

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
  repositories = createRepositories(connection.db);
});
afterAll(() => connection.close());

const account = SEED_ACCOUNTS.xMain;
const makePost = (key: string, overrides: Partial<UnifiedPost> = {}): UnifiedPost => ({
  id: stableId('post', account.id, key),
  connectedAccountId: account.id,
  platform: 'x',
  platformPostId: key,
  feedSourceType: 'mention',
  replyCapability: 'inline_api',
  externalUrl: `https://x.com/a/status/${key}`,
  mediaType: 'text',
  mediaUrls: [],
  title: null,
  body: 'Hello',
  authorHandle: 'a',
  authorDisplayName: 'A',
  publishedAt: NOW,
  ...overrides,
});
const makeComment = (
  post: UnifiedPost,
  key: string,
  overrides: Partial<UnifiedComment> = {},
): UnifiedComment => ({
  id: stableId('comment', post.id, key),
  postId: post.id,
  parentCommentId: null,
  platform: 'x',
  platformCommentId: key,
  body: key,
  authorHandle: 'a',
  authorDisplayName: 'A',
  isOwn: false,
  publishedAt: NOW,
  ...overrides,
});

describe('posts', () => {
  it('counts only new posts and updates existing ones', async () => {
    const { posts } = repositories;
    expect(await posts.saveMany([makePost('p1'), makePost('p2'), makePost('p1')])).toBe(2);
    expect(await posts.saveMany([makePost('p1', { body: 'Edited' }), makePost('p3')])).toBe(1);
    expect((await posts.find(SEED_USER_ID, makePost('p1').id))?.body).toBe('Edited');
    expect(await posts.saveMany([])).toBe(0);
  });

  it('keeps the closest source, whichever arrives first', async () => {
    const { posts } = repositories;
    const watched = { feedSourceType: 'watchlist', replyCapability: 'deep_link_only' } as const;
    await posts.saveMany([makePost('both')]);
    await posts.saveMany([makePost('both', watched)]);
    expect(await posts.find(SEED_USER_ID, makePost('both').id)).toMatchObject({
      feedSourceType: 'mention',
      replyCapability: 'inline_api',
    });
    await posts.saveMany([makePost('both2', watched)]);
    await posts.saveMany([makePost('both2')]);
    expect(await posts.find(SEED_USER_ID, makePost('both2').id)).toMatchObject({
      feedSourceType: 'mention',
      replyCapability: 'inline_api',
    });
  });

  it('reports the newest recorded comment count', async () => {
    const { posts } = repositories;
    const post = makePost('counted');
    await posts.saveMany([post, makePost('uncounted')]);
    const snapshot = (capturedAt: string, comments: number | null) => ({
      id: stableId('metric', post.id, capturedAt),
      connectedAccountId: account.id,
      postId: post.id,
      capturedAt,
      likes: 1,
      comments,
      shares: null,
      views: null,
      followers: null,
    });
    await posts.saveMetrics([snapshot(LATER, 5), snapshot(NOW, 2)]);
    const counts = await posts.latestCommentCounts([post.id, makePost('uncounted').id]);
    expect([...counts]).toEqual([[post.id, 5]]);
  });
});

it('saves threads whose parents are missing, and links them once they arrive', async () => {
  const { posts, comments } = repositories;
  const post = makePost('thread');
  await posts.saveMany([post]);
  const parent = makeComment(post, 'parent');
  const child = makeComment(post, 'child', { parentCommentId: parent.id });

  expect(await comments.saveMany([child])).toBe(1);
  expect((await comments.find(SEED_USER_ID, child.id))?.parentCommentId).toBeNull();
  expect(await comments.saveMany([child, parent, child])).toBe(1);
  expect((await comments.find(SEED_USER_ID, child.id))?.parentCommentId).toBe(parent.id);
});

describe('accounts', () => {
  const credentials = {
    encryptedAccessToken: 'v1.a',
    encryptedRefreshToken: 'v1.b',
    tokenExpiresAt: LATER,
  };
  const fresh = {
    id: stableId('account', 'x', 'new'),
    userId: SEED_USER_ID,
    platform: 'x',
    platformAccountId: 'new',
    handle: 'new',
    displayName: 'New',
  } satisfies Partial<ConnectedAccount>;

  it('connects, expires and reconnects an account', async () => {
    const { accounts } = repositories;
    await accounts.connect(fresh, credentials);
    expect(await accounts.findCredentials(fresh.id)).toEqual(credentials);
    await accounts.setStatus(fresh.id, 'expired');
    expect((await accounts.find(SEED_USER_ID, fresh.id))?.status).toBe('expired');

    await accounts.connect({ ...fresh, handle: 'renamed' }, { ...credentials, encryptedRefreshToken: null });
    expect(await accounts.find(SEED_USER_ID, fresh.id)).toMatchObject({
      status: 'active',
      handle: 'renamed',
      tokenExpiresAt: LATER,
    });
    expect((await accounts.findCredentials(fresh.id))?.encryptedRefreshToken).toBeNull();
    expect(await accounts.findCredentials(account.id)).toBeNull();
  });

  it("does not take over another user's account", async () => {
    const [other] = await connection.db
      .insert(schema.users)
      .values({ email: 'other@example.com', displayName: 'Other' })
      .returning();
    if (!other) throw new Error('No user');
    const { accounts } = repositories;
    await expect(
      accounts.connect({ ...fresh, userId: other.id }, { ...credentials, encryptedAccessToken: 'stolen' }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await accounts.findCredentials(fresh.id))?.encryptedAccessToken).not.toBe('stolen');
  });

  it('shows how the last sync went and remembers positions', async () => {
    const { accounts, syncStates } = repositories;
    expect(await syncStates.find(account.id)).toBeNull();
    const state = { newestPostIds: { mention: '9' }, at: NOW, status: 'ok' as const, errorCode: null };
    await syncStates.save(account.id, state);
    await syncStates.save(account.id, { ...state, at: LATER, status: 'rate_limited' });
    expect(await syncStates.find(account.id)).toEqual({ newestPostIds: { mention: '9' } });
    const listed = (await accounts.list(SEED_USER_ID)).find(({ id }) => id === account.id);
    expect(listed?.lastSync).toEqual({ at: LATER, status: 'rate_limited' });
  });
});

describe('reply outbox', () => {
  const post = makePost('outbox');
  const request = { connectedAccountId: account.id, postId: post.id, parentCommentId: null, body: 'Hi' };
  beforeAll(() => repositories.posts.saveMany([post]));

  it('lets exactly one of many simultaneous attempts through', async () => {
    const { outbox } = repositories;
    const claims = await Promise.all(
      Array.from({ length: 10 }, () => outbox.claim(SEED_USER_ID, 'race', request)),
    );
    expect(claims.filter((id) => id !== null)).toHaveLength(1);
  });

  it('reopens only failed attempts', async () => {
    const { outbox } = repositories;
    const id = await outbox.claim(SEED_USER_ID, 'k', request);
    if (!id) throw new Error('Not claimed');
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBeNull();

    await outbox.markFailed(id, 'RATE_LIMITED');
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBe(id);

    const reply = makeComment(post, 'r1', { isOwn: true });
    await outbox.markSent(id, reply);
    expect(await outbox.find(SEED_USER_ID, 'k')).toEqual({ id, status: 'sent_upstream', reply, ...request });
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBeNull();
    await outbox.markCompleted(id);
    expect((await outbox.find(SEED_USER_ID, 'k'))?.status).toBe('completed');
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBeNull();

    const [row] = await connection.db
      .select()
      .from(schema.replyOutbox)
      .where(eq(schema.replyOutbox.id, id));
    expect(row).toMatchObject({ platformCommentId: 'r1', errorCode: null });
  });
});

it('hands out each login once and clears expired ones', async () => {
  const { oauthStates } = repositories;
  const login = {
    stateHash: 'hash-1',
    userId: SEED_USER_ID,
    provider: 'x' as const,
    encryptedCodeVerifier: 'v1.c',
    expiresAt: LATER,
  };
  await oauthStates.save(login, NOW);
  expect(await oauthStates.take('unknown')).toBeNull();
  expect(await oauthStates.take('hash-1')).toEqual(login);
  expect(await oauthStates.take('hash-1')).toBeNull();

  await oauthStates.save(login, NOW);
  await oauthStates.save({ ...login, stateHash: 'hash-2' }, '2026-06-01T13:00:00.000Z');
  expect(await oauthStates.take('hash-1')).toBeNull();
});

describe('read ledger', () => {
  const day = { userId: SEED_USER_ID, platform: 'x' as const, day: '2026-06-01' };

  it('never passes the cap, even with simultaneous reservations', async () => {
    const { usage } = repositories;
    const granted = await Promise.all(Array.from({ length: 8 }, () => usage.reserve(day, 20, 5, 90)));
    expect(granted.reduce<number>((sum, reads) => sum + (reads ?? 0), 0)).toBe(90);
    expect(granted.filter((reads) => reads === null)).toHaveLength(3);
    expect(await usage.get(day)).toBe(90);
  });

  it('gives reads back, and starts again the next day', async () => {
    const { usage } = repositories;
    await usage.release(day, 15);
    expect(await usage.reserve(day, 20, 5, 90)).toBe(15);
    expect(await usage.reserve({ ...day, day: '2026-06-02' }, 20, 5, 90)).toBe(20);
    await usage.release(day, 1_000);
    expect(await usage.get(day)).toBe(0);
  });
});

it('lists the handles of contacts tagged for the watchlist', async () => {
  const { contacts } = repositories;
  expect(await contacts.listWatchedHandles(SEED_USER_ID, 'instagram')).toEqual(['northlight.studio']);
  expect(await contacts.listWatchedHandles(SEED_USER_ID, 'x')).toEqual([]);
});
