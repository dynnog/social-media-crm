import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  migrationsFolder,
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
    expect(await posts.saveMany(SEED_USER_ID, [makePost('p1'), makePost('p2'), makePost('p1')])).toBe(2);
    expect(await posts.saveMany(SEED_USER_ID, [makePost('p1', { body: 'Edited' }), makePost('p3')])).toBe(1);
    expect((await posts.find(SEED_USER_ID, makePost('p1').id))?.body).toBe('Edited');
    expect(await posts.saveMany(SEED_USER_ID, [])).toBe(0);
  });

  it('keeps the closest source, whichever arrives first', async () => {
    const { posts } = repositories;
    const watched = { feedSourceType: 'watchlist', replyCapability: 'deep_link_only' } as const;
    await posts.saveMany(SEED_USER_ID, [makePost('both')]);
    await posts.saveMany(SEED_USER_ID, [makePost('both', watched)]);
    expect(await posts.find(SEED_USER_ID, makePost('both').id)).toMatchObject({
      feedSourceType: 'mention',
      replyCapability: 'inline_api',
    });
    await posts.saveMany(SEED_USER_ID, [makePost('both2', watched)]);
    await posts.saveMany(SEED_USER_ID, [makePost('both2')]);
    expect(await posts.find(SEED_USER_ID, makePost('both2').id)).toMatchObject({
      feedSourceType: 'mention',
      replyCapability: 'inline_api',
    });
  });

  it('reports the newest recorded comment count', async () => {
    const { posts } = repositories;
    const post = makePost('counted');
    await posts.saveMany(SEED_USER_ID, [post, makePost('uncounted')]);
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
    await posts.saveMetrics(SEED_USER_ID, [snapshot(LATER, 5), snapshot(NOW, 2)]);
    const counts = await posts.latestCommentCounts(SEED_USER_ID, [post.id, makePost('uncounted').id]);
    expect([...counts]).toEqual([[post.id, 5]]);
  });
});

it('saves threads whose parents are missing, and links them once they arrive', async () => {
  const { posts, comments } = repositories;
  const post = makePost('thread');
  await posts.saveMany(SEED_USER_ID, [post]);
  const parent = makeComment(post, 'parent');
  const child = makeComment(post, 'child', { parentCommentId: parent.id });

  expect(await comments.saveMany(SEED_USER_ID, [child])).toBe(1);
  expect((await comments.find(SEED_USER_ID, child.id))?.parentCommentId).toBeNull();
  expect(await comments.saveMany(SEED_USER_ID, [child, parent, child])).toBe(1);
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
    expect(await accounts.connect(fresh, credentials)).toBe(true);
    expect(await accounts.findCredentials(SEED_USER_ID, fresh.id)).toEqual(credentials);
    await accounts.setStatus(SEED_USER_ID, fresh.id, 'expired');
    expect((await accounts.find(SEED_USER_ID, fresh.id))?.status).toBe('expired');

    await accounts.connect({ ...fresh, handle: 'renamed' }, { ...credentials, encryptedRefreshToken: null });
    expect(await accounts.find(SEED_USER_ID, fresh.id)).toMatchObject({
      status: 'active',
      handle: 'renamed',
      tokenExpiresAt: LATER,
    });
    expect((await accounts.findCredentials(SEED_USER_ID, fresh.id))?.encryptedRefreshToken).toBeNull();
    expect(await accounts.findCredentials(SEED_USER_ID, account.id)).toBeNull();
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
    expect((await accounts.findCredentials(SEED_USER_ID, fresh.id))?.encryptedAccessToken).not.toBe('stolen');
  });

  it('shows how the last sync went and remembers positions', async () => {
    const { accounts, syncStates } = repositories;
    expect(await syncStates.find(SEED_USER_ID, account.id)).toBeNull();
    const state = { newestPostIds: { mention: '9' }, at: NOW, status: 'ok' as const, errorCode: null };
    await syncStates.save(SEED_USER_ID, account.id, state);
    await syncStates.save(SEED_USER_ID, account.id, { ...state, at: LATER, status: 'rate_limited' });
    expect(await syncStates.find(SEED_USER_ID, account.id)).toEqual({ newestPostIds: { mention: '9' } });
    const listed = (await accounts.list(SEED_USER_ID)).find(({ id }) => id === account.id);
    expect(listed?.lastSync).toEqual({ at: LATER, status: 'rate_limited' });
  });
});

describe('reply outbox', () => {
  const post = makePost('outbox');
  const request = { connectedAccountId: account.id, postId: post.id, parentCommentId: null, body: 'Hi' };
  beforeAll(() => repositories.posts.saveMany(SEED_USER_ID, [post]));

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

    await outbox.markFailed(SEED_USER_ID, id, 'RATE_LIMITED');
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBe(id);

    const reply = makeComment(post, 'r1', { isOwn: true });
    await outbox.markSent(SEED_USER_ID, id, reply);
    expect(await outbox.find(SEED_USER_ID, 'k')).toEqual({ id, status: 'sent_upstream', reply, ...request });
    expect(await outbox.claim(SEED_USER_ID, 'k', request)).toBeNull();
    await outbox.markCompleted(SEED_USER_ID, id);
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

it('adds the ledger and the profile cache without touching anything that exists', () => {
  const file = readFileSync(join(migrationsFolder, '0006_cost_quota_hardening.sql'), 'utf8');
  const statements = file.split('--> statement-breakpoint').map((statement) => statement.trim());
  expect(statements).toHaveLength(5);
  const added = /^(CREATE TABLE|CREATE UNIQUE INDEX "platform_profile_cache_\w+" ON|ALTER TABLE) "(platform_profile_cache|usage_ledger)"/;
  for (const statement of statements) {
    expect(statement).toMatch(added);
    expect(statement.replace('ON DELETE cascade ON UPDATE no action', '')).not.toMatch(
      /\b(DROP|DELETE|UPDATE|INSERT|TRUNCATE|RENAME|SET)\b/i,
    );
  }
});

describe('usage ledger', () => {
  const spending = {
    userId: SEED_USER_ID,
    meter: 'x_spend' as const,
    accountId: SEED_ACCOUNTS.xMain.id,
    period: '2026-06',
  };

  it('never passes the cap, even with simultaneous reservations', async () => {
    const { usage } = repositories;
    // $0.90, in items of $0.01.
    const items = { size: 10_000, wanted: 20, minimum: 5, cap: 900_000 };
    const granted = await Promise.all(Array.from({ length: 8 }, () => usage.reserve(spending, items)));
    expect(granted.reduce<number>((sum, count) => sum + (count ?? 0), 0)).toBe(90);
    expect(granted.filter((count) => count === null)).toHaveLength(3);
    expect(await usage.get(spending)).toBe(900_000);
  });

  it('only grants whole items, and gives back what is released', async () => {
    const { usage } = repositories;
    const items = { size: 10_000, wanted: 20, minimum: 1, cap: 900_000 };
    await usage.release(spending, 29_999);
    expect(await usage.reserve(spending, items)).toBe(2);
    expect(await usage.get(spending)).toBe(890_001);
    expect(await usage.reserve(spending, items)).toBeNull();
    await usage.release(spending, 0);
    await usage.release(spending, 9_999_999);
    expect(await usage.get(spending)).toBe(0);
  });

  it('keeps periods, accounts and limits apart', async () => {
    const { usage } = repositories;
    const once = { wanted: 1, minimum: 1, cap: 1 };
    const others = [
      spending,
      { ...spending, period: '2026-07' },
      { ...spending, accountId: SEED_ACCOUNTS.instagramMain.id },
      { ...spending, meter: 'x_following_import' as const },
      { userId: SEED_USER_ID, meter: 'ai_draft' as const, period: '2026-06' },
    ];
    for (const other of others) expect(await usage.reserve(other, once)).toBe(1);
    for (const other of others) expect(await usage.reserve(other, once)).toBeNull();
  });

  it('counts large amounts exactly, and survives a cap that was lowered', async () => {
    const { usage } = repositories;
    const large = { ...spending, period: '2026-08' };
    const items = { size: 200_000, wanted: 1, minimum: 1, cap: Number.MAX_SAFE_INTEGER };
    expect(await usage.reserve(large, { ...items, size: 5_000_000_000_001 })).toBe(1);
    expect(await usage.reserve(large, items)).toBe(1);
    expect(await usage.get(large)).toBe(5_000_000_200_001);
    expect(await usage.reserve(large, { ...items, cap: 1 })).toBeNull();
  });
});

describe('profile cache', () => {
  const profile = (platformUserId: string, handle: string, displayName = handle) => ({
    platformUserId,
    handle,
    displayName,
    avatarUrl: null,
    fetchedAt: NOW,
  });
  const names = async () => {
    const found = await repositories.profiles.findByIds('x', ['1', '2', '3']);
    return found.map(({ platformUserId, handle }) => `${platformUserId} ${handle}`).sort();
  };

  it('finds a profile by handle or id, on its own platform', async () => {
    const { profiles } = repositories;
    const ana = { ...profile('1', 'ana', 'Ana'), avatarUrl: 'https://img.example/a.jpg' };
    await profiles.save('x', [ana, profile('2', 'ben')]);
    expect(await profiles.findByHandle('x', 'ana')).toEqual(ana);
    expect(await profiles.findByHandle('threads', 'ana')).toBeNull();
    expect(await profiles.findByHandle('x', 'nobody')).toBeNull();
    expect(await names()).toEqual(['1 ana', '2 ben']);
    expect(await profiles.findByIds('x', [])).toEqual([]);
    await profiles.save('threads', [profile('1', 'ana')]);
    expect(await names()).toEqual(['1 ana', '2 ben']);
  });

  it('follows handles that change hands, and never fails on repeats', async () => {
    const { profiles } = repositories;
    await profiles.save('x', []);
    // Ana took a new name, and someone else took her old one.
    await profiles.save('x', [profile('1', 'ana_b')]);
    expect(await profiles.findByHandle('x', 'ana')).toBeNull();
    await profiles.save('x', [profile('3', 'ana'), profile('3', 'ana', 'Again')]);
    expect(await names()).toEqual(['1 ana_b', '2 ben', '3 ana']);
    await profiles.save('x', [profile('1', 'ben')]);
    expect(await names()).toEqual(['1 ben', '3 ana']);
    await Promise.all(Array.from({ length: 5 }, () => profiles.save('x', [profile('2', 'cleo')])));
    expect(await names()).toEqual(['1 ben', '2 cleo', '3 ana']);
  });
});

it('finds own posts whose counts are due to be read again', async () => {
  const { posts } = repositories;
  const accountId = SEED_ACCOUNTS.xBuilds.id;
  const make = (key: string, publishedAt: string, feedSourceType: 'owned' | 'mention' = 'owned') =>
    makePost(`due_${key}`, {
      id: stableId('post', accountId, key),
      connectedAccountId: accountId,
      feedSourceType,
      publishedAt,
    });
  const recent = '2026-06-01T10:00:00.000Z';
  const all = {
    never: make('never', '2026-06-01T11:00:00.000Z'),
    old: make('old', recent),
    fresh: make('fresh', recent),
    unread: make('unread', '2026-06-01T09:00:00.000Z'),
    past: make('past', '2026-05-20T10:00:00.000Z'),
    mention: make('mention', recent, 'mention'),
  };
  await posts.saveMany(SEED_USER_ID, Object.values(all));
  const count = (post: UnifiedPost, capturedAt: string, comments: number | null) => ({
    id: stableId('metric', post.id, capturedAt),
    connectedAccountId: accountId,
    postId: post.id,
    capturedAt,
    likes: 1,
    comments,
    shares: null,
    views: null,
    followers: null,
  });
  const [early, late] = ['2026-06-01T10:30:00.000Z', '2026-06-01T11:30:00.000Z'];
  await posts.saveMetrics(SEED_USER_ID, [
    count(all.old, early, 1),
    count(all.fresh, early, 1),
    count(all.fresh, late, 2),
    count(all.unread, early, 1),
    // Its comments could not be read then.
    count(all.unread, late, null),
  ]);
  const query = {
    userId: SEED_USER_ID,
    accountId,
    publishedSince: '2026-05-29T00:00:00.000Z',
    countedBefore: '2026-06-01T11:00:00.000Z',
    limit: 10,
  };
  const due = async (change: Partial<typeof query> = {}) =>
    (await posts.listOutdated({ ...query, ...change })).map((post) => post.platformPostId);
  expect(await due()).toEqual(['due_never', 'due_old', 'due_unread']);
  expect(await due({ limit: 1 })).toEqual(['due_never']);
  expect(await due({ accountId: SEED_ACCOUNTS.instagramMain.id })).toEqual([]);
  expect(await due({ userId: stableId('user', 'other') })).toEqual([]);
});

it('lists the handles of contacts tagged for the watchlist', async () => {
  const { contacts } = repositories;
  expect(await contacts.listWatchedHandles(SEED_USER_ID, 'instagram')).toEqual(['northlight.studio']);
  expect(await contacts.listWatchedHandles(SEED_USER_ID, 'x')).toEqual([]);
});
