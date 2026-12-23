import { describe, expect, it } from 'vitest';
import {
  AuthExpiredError,
  FEED_SOURCE_TYPES,
  MOCK_NOW,
  MockMetaAdapter,
  NotFoundError,
  PlatformMismatchError,
  ReplyNotSupportedError,
  unifiedCommentSchema,
  unifiedPostSchema,
  ValidationError,
  type ConnectedAccount,
  type FeedSourceType,
  type UnifiedPost,
} from '../src/index.js';
import { makeAccount } from './fixtures.js';

const instagram = makeAccount('instagram', 'ig_1');
const secondInstagram = makeAccount('instagram', 'ig_2');

async function firstPost(
  adapter: MockMetaAdapter,
  account: ConnectedAccount,
  sourceType: FeedSourceType,
): Promise<UnifiedPost> {
  const { items } = await adapter.fetchPosts(account, { sourceType, limit: 10 });
  const post = items[0];
  if (!post) throw new Error(`No ${sourceType} fixture`);
  return post;
}

describe.each(['instagram', 'facebook', 'threads'] as const)('MockMetaAdapter on %s', (platform) => {
  const account = makeAccount(platform, `${platform}_1`);

  it.each(FEED_SOURCE_TYPES)('fetches valid %s posts', async (sourceType) => {
    const { items } = await new MockMetaAdapter().fetchPosts(account, { sourceType, limit: 10 });
    expect(items.length).toBeGreaterThan(0);
    for (const post of items) {
      expect(unifiedPostSchema.parse(post)).toEqual(post);
      expect(post).toMatchObject({
        platform,
        connectedAccountId: account.id,
        feedSourceType: sourceType,
        replyCapability: sourceType === 'watchlist' ? 'deep_link_only' : 'inline_api',
      });
    }
  });

  it.each(['owned', 'mention'] as const)('replies inline to %s posts', async (sourceType) => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, account, sourceType);
    const reply = await adapter.postReply(account, { post, body: 'Thank you!' });

    expect(unifiedCommentSchema.parse(reply)).toEqual(reply);
    expect(reply).toMatchObject({
      postId: post.id,
      parentCommentId: null,
      authorHandle: account.handle,
      isOwn: true,
    });
    const { items } = await adapter.fetchComments(account, post, { limit: 50 });
    expect(items).toContainEqual(reply);
  });

  it('refuses to reply to watchlist posts and links out instead', async () => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, account, 'watchlist');
    const attempt = adapter.postReply(account, { post, body: 'Hi' });
    await expect(attempt).rejects.toBeInstanceOf(ReplyNotSupportedError);
    await expect(attempt).rejects.toMatchObject({
      code: 'REPLY_NOT_SUPPORTED',
      externalUrl: post.externalUrl,
    });
  });
});

describe('MockMetaAdapter', () => {
  it('refuses a watchlist reply even if the post is mislabelled inline_api', async () => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, instagram, 'watchlist');
    await expect(
      adapter.postReply(instagram, {
        post: { ...post, replyCapability: 'inline_api' },
        body: 'Hi',
      }),
    ).rejects.toBeInstanceOf(ReplyNotSupportedError);
  });

  it('returns nested comments, parents before replies', async () => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, instagram, 'owned');
    const { items } = await adapter.fetchComments(instagram, post, { limit: 50 });

    const [question, answer, followUp] = items;
    expect(items).toHaveLength(4);
    expect(question?.parentCommentId).toBeNull();
    expect(answer).toMatchObject({ parentCommentId: question?.id, isOwn: true });
    expect(followUp).toMatchObject({ parentCommentId: answer?.id, isOwn: false });
  });

  it('replies to a comment, but not to one from another post', async () => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, instagram, 'owned');
    const other = await firstPost(adapter, instagram, 'mention');
    const { items } = await adapter.fetchComments(instagram, post, { limit: 1 });
    const parentComment = items[0];
    expect(parentComment).toBeDefined();

    const reply = await adapter.postReply(instagram, { post, parentComment, body: 'Yes' });
    expect(reply.parentCommentId).toBe(parentComment?.id);
    await expect(
      adapter.postReply(instagram, { post: other, parentComment, body: 'Yes' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('only replies from the account the post was fetched through', async () => {
    const adapter = new MockMetaAdapter();
    const post = await firstPost(adapter, instagram, 'owned');
    await expect(
      adapter.postReply(secondInstagram, { post, body: 'Hi' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('is deterministic across instances', async () => {
    const run = async () => {
      const adapter = new MockMetaAdapter();
      const post = await firstPost(adapter, instagram, 'owned');
      await adapter.postReply(instagram, { post, body: 'Same' });
      const { metrics } = await adapter.fetchPosts(instagram, { sourceType: 'owned', limit: 10 });
      return {
        post,
        comments: await adapter.fetchComments(instagram, post, { limit: 50 }),
        metrics,
      };
    };
    expect(await run()).toEqual(await run());
  });

  it('rejects accounts from other platforms', async () => {
    const adapter = new MockMetaAdapter();
    const x = makeAccount('x', 'x_1');
    await expect(
      adapter.fetchPosts(x, { sourceType: 'owned', limit: 1 }),
    ).rejects.toBeInstanceOf(PlatformMismatchError);

    const threads = makeAccount('threads', 'th_1');
    const post = await firstPost(adapter, instagram, 'owned');
    await expect(adapter.postReply(threads, { post, body: 'Hi' })).rejects.toBeInstanceOf(
      PlatformMismatchError,
    );
  });

  it.each([{ status: 'revoked' as const }, { tokenExpiresAt: MOCK_NOW }])(
    'reports an unusable account: %j',
    async (overrides) => {
      const account = makeAccount('instagram', 'ig_1', overrides);
      await expect(
        new MockMetaAdapter().fetchPosts(account, { sourceType: 'owned', limit: 1 }),
      ).rejects.toBeInstanceOf(AuthExpiredError);
    },
  );
});
