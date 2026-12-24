import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  buildXReplyIntentUrl,
  createAdapterRegistry,
  DomainError,
  FEED_SOURCE_TYPES,
  MockMetaAdapter,
  MockXAdapter,
  RateLimitError,
  ReplyNotSupportedError,
  unifiedCommentSchema,
  unifiedPostSchema,
} from '../src/index.js';
import { makeAccount } from './fixtures.js';

const main = makeAccount('x', 'x_1');
const builds = makeAccount('x', 'x_2');

describe('MockXAdapter', () => {
  it.each(['owned', 'mention'] as const)('fetches %s posts and replies inline', async (sourceType) => {
    const adapter = new MockXAdapter();
    const { items } = await adapter.fetchPosts(main, { sourceType, limit: 10 });
    expect(items.length).toBeGreaterThan(0);

    for (const post of items) {
      expect(unifiedPostSchema.parse(post)).toEqual(post);
      expect(post).toMatchObject({
        platform: 'x',
        feedSourceType: sourceType,
        replyCapability: 'inline_api',
      });
      const reply = await adapter.postReply(main, { post, body: 'On it' });
      expect(unifiedCommentSchema.parse(reply)).toEqual(reply);
      expect(reply).toMatchObject({ postId: post.id, authorHandle: main.handle, isOwn: true });
    }
  });

  it('links out for watchlist posts and refuses to reply, even if mislabelled', async () => {
    const adapter = new MockXAdapter();
    const { items } = await adapter.fetchPosts(main, { sourceType: 'watchlist', limit: 10 });
    expect(items.length).toBeGreaterThan(0);

    for (const post of items) {
      expect(unifiedPostSchema.parse(post)).toEqual(post);
      expect(post.replyCapability).toBe('deep_link_only');
      for (const attempted of [post, { ...post, replyCapability: 'inline_api' as const }]) {
        const attempt = adapter.postReply(main, { post: attempted, body: 'Hi' });
        await expect(attempt).rejects.toBeInstanceOf(ReplyNotSupportedError);
        await expect(attempt).rejects.toMatchObject({
          externalUrl: post.externalUrl,
          manualReplyUrl: buildXReplyIntentUrl(post.platformPostId),
        });
      }
      expect((await adapter.fetchComments(main, post, { limit: 50 })).items).toHaveLength(1);
    }
  });

  it('stamps replies with the given clock', async () => {
    const now = new Date('2026-06-01T10:00:00.000Z');
    const adapter = new MockXAdapter({ now: () => now });
    const { items } = await adapter.fetchPosts(main, { sourceType: 'owned', limit: 1 });
    const post = items[0];
    if (!post) throw new Error('No owned fixture');
    const reply = await adapter.postReply(main, { post, body: 'Now' });
    expect(reply.publishedAt).toBe(now.toISOString());
  });

  it('keeps accounts apart, even when both watch the same post', async () => {
    const adapter = new MockXAdapter();
    const fetchAll = async (account: typeof main) => {
      const pages = await Promise.all(
        FEED_SOURCE_TYPES.map((sourceType) =>
          adapter.fetchPosts(account, { sourceType, limit: 10 }),
        ),
      );
      return pages.flatMap((page) => page.items);
    };
    const [mine, theirs] = [await fetchAll(main), await fetchAll(builds)];

    expect(mine.every((post) => post.connectedAccountId === main.id)).toBe(true);
    expect(theirs.every((post) => post.connectedAccountId === builds.id)).toBe(true);
    expect(new Set([...mine, ...theirs].map((post) => post.id)).size).toBe(
      mine.length + theirs.length,
    );
    const watched = (posts: typeof mine) =>
      posts.filter((p) => p.feedSourceType === 'watchlist').map((p) => p.platformPostId);
    expect(watched(mine)).toEqual(watched(theirs));
  });

  it('can reply from a second account', async () => {
    const adapter = new MockXAdapter();
    const { items } = await adapter.fetchPosts(main, { sourceType: 'owned', limit: 1 });
    const post = items[0];
    if (!post) throw new Error('No owned fixture');
    const reply = await adapter.postReply(builds, { post, body: 'Congrats' });
    expect(reply.authorHandle).toBe(builds.handle);
  });

  it('pages through posts', async () => {
    const adapter = new MockXAdapter();
    const first = await adapter.fetchPosts(main, { sourceType: 'owned', limit: 1 });
    expect(first.nextCursor).not.toBeNull();
    const second = await adapter.fetchPosts(main, {
      sourceType: 'owned',
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.nextCursor).toBeNull();
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
  });
});

describe('adapter registry and errors', () => {
  it('routes by platform and rejects platforms without an adapter', () => {
    const meta = new MockMetaAdapter();
    const x = new MockXAdapter();
    const registry = createAdapterRegistry([meta, x]);
    expect(registry.get('threads')).toBe(meta);
    expect(registry.get('x')).toBe(x);
    expect(() => registry.get('youtube')).toThrow(AdapterError);
    expect(() => createAdapterRegistry([x, x])).toThrow('Two adapters');
  });

  it('keeps the error hierarchy and retry details', () => {
    const error = new RateLimitError('x', 30_000);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toMatchObject({
      name: 'RateLimitError',
      code: 'RATE_LIMITED',
      platform: 'x',
      retryAfterMs: 30_000,
    });
  });
});

it('leaves out watched posts from before the time asked for', async () => {
  const adapter = new MockXAdapter();
  const read = async (since?: string) =>
    (await adapter.fetchPosts(main, { sourceType: 'watchlist', limit: 10, since })).items.length;
  expect(await read()).toBe(1);
  // The mock's post is from 10:30.
  expect(await read('2026-01-15T10:30:00.000Z')).toBe(1);
  expect(await read('2026-01-15T10:30:00.001Z')).toBe(0);
});

it('has people to follow, and counts them against the budget', async () => {
  const adapter = new MockXAdapter();
  const all = await adapter.fetchFollowing(main, { limit: 50 });
  expect(all).toMatchObject({ budgetLimited: false });
  expect(all.accounts[0]).toMatchObject({ handle: 'mayamakes', displayName: 'Maya Okafor' });
  expect(await adapter.fetchFollowing(main, { limit: 50 })).toEqual(all);

  let left = 25_000;
  const budget = {
    reserve: async (itemCost: number, wanted: number) => {
      const granted = Math.min(wanted, Math.floor(left / itemCost));
      left -= granted * itemCost;
      return granted || null;
    },
    release: async (micros: number) => void (left += micros),
  };
  const some = await adapter.fetchFollowing(main, { limit: 50, budget });
  expect(some).toEqual({ accounts: all.accounts.slice(0, 2), budgetLimited: true });
  expect(await adapter.fetchFollowing(main, { limit: 50, budget })).toEqual({
    accounts: [],
    budgetLimited: true,
  });
  expect(left).toBe(5_000);
});
