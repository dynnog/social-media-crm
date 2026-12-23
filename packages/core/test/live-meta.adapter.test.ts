import { describe, expect, it, vi } from 'vitest';
import {
  AdapterError,
  AuthExpiredError,
  HttpNetworkError,
  LiveMetaAdapter,
  RateLimitError,
  ReplyNotSupportedError,
  ReplyOutcomeUnknownError,
  replyCapabilityFor,
  stableId,
  unifiedCommentSchema,
  unifiedPostSchema,
  ValidationError,
  type FeedSourceType,
  type Platform,
  type UnifiedPost,
} from '../src/index.js';
import { makeAccount } from './fixtures.js';
import { fakeHttp, type FakeReply, type SeenRequest } from './support/fake-http.js';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const instagram = makeAccount('instagram', '178', { handle: 'me.ig', displayName: 'Me' });
const facebook = makeAccount('facebook', '555', { handle: 'mypage', displayName: 'My Page' });
const threads = makeAccount('threads', '901', { handle: 'me.th', displayName: 'Me' });
const accounts = { instagram, facebook, threads };
type MetaPlatform = keyof typeof accounts;

function setUp(handler: (request: SeenRequest) => FakeReply) {
  const { http, requests } = fakeHttp(handler);
  const sleep = vi.fn(async () => {});
  const adapter = new LiveMetaAdapter({
    http,
    accessTokenFor: async () => 'page-token',
    appSecret: 'app-secret',
    now: () => NOW,
    sleep,
  });
  return { adapter, requests, sleep };
}

const makePost = (platform: MetaPlatform, source: FeedSourceType): UnifiedPost => ({
  id: stableId('post', accounts[platform].id, 'p1'),
  connectedAccountId: accounts[platform].id,
  platform,
  platformPostId: 'p1',
  feedSourceType: source,
  replyCapability: replyCapabilityFor(source),
  externalUrl: `https://example.com/${platform}/p1`,
  mediaType: 'text',
  mediaUrls: [],
  title: null,
  body: '',
  authorHandle: 'someone',
  authorDisplayName: 'Someone',
  publishedAt: '2026-06-01T10:00:00.000Z',
});
const makeParent = (post: UnifiedPost) => ({
  id: stableId('comment', post.id, 'c1'),
  postId: post.id,
  parentCommentId: null,
  platform: post.platform as Platform,
  platformCommentId: 'c1',
  body: 'Q',
  authorHandle: 'fan',
  authorDisplayName: 'Fan',
  isOwn: false,
  publishedAt: '2026-06-01T10:05:00.000Z',
});

const igMedia = {
  id: 'm1',
  caption: 'Hello',
  media_type: 'VIDEO',
  media_product_type: 'REELS',
  media_url: 'https://cdn.example/m1.mp4',
  permalink: 'https://www.instagram.com/reel/m1/',
  timestamp: '2026-06-01T10:00:00+0000',
  like_count: 7,
  comments_count: 2,
};

describe('LiveMetaAdapter on Instagram', () => {
  it('maps own posts and signs the request', async () => {
    const { adapter, requests } = setUp(() => ({
      body: {
        data: [igMedia, { ...igMedia, id: 'm2', media_product_type: 'FEED', media_type: 'CAROUSEL_ALBUM', caption: undefined }],
        paging: { cursors: { after: 'abc' }, next: 'https://graph.facebook.com/next?access_token=x' },
      },
    }));
    const page = await adapter.fetchPosts(instagram, { sourceType: 'owned', limit: 20 });
    for (const post of page.items) expect(unifiedPostSchema.parse(post)).toEqual(post);
    expect(page.items[0]).toMatchObject({
      platformPostId: 'm1',
      replyCapability: 'inline_api',
      externalUrl: igMedia.permalink,
      mediaType: 'short',
      body: 'Hello',
      authorHandle: 'me.ig',
      publishedAt: '2026-06-01T10:00:00.000Z',
    });
    expect(page.items[1]).toMatchObject({ mediaType: 'carousel', body: '' });
    expect(page.metrics[0]).toMatchObject({ likes: 7, comments: 2, views: null });
    expect(page.nextCursor).toBe('abc');
    expect(requests[0]).toMatchObject({
      path: 'graph.facebook.com/v27.0/178/media',
      params: {
        access_token: 'page-token',
        // HMAC-SHA256 of the token, computed separately with Node's crypto module.
        appsecret_proof: 'd8b448b9cc7d64c51098271805b3cc20b5b715e52bd587eb71b610259587c856',
      },
    });
  });

  it('maps posts the account is tagged in, and ends without a next page', async () => {
    const { adapter, requests } = setUp(() => ({
      body: { data: [{ ...igMedia, username: 'Friend' }], paging: { cursors: { after: 'abc' } } },
    }));
    const page = await adapter.fetchPosts(instagram, { sourceType: 'mention', limit: 20 });
    expect(page.items[0]).toMatchObject({ feedSourceType: 'mention', replyCapability: 'inline_api', authorHandle: 'friend' });
    expect(page.nextCursor).toBeNull();
    expect(requests[0]?.path).toBe('graph.facebook.com/v27.0/178/tags');
  });

  it('reads watched accounts through Business Discovery, as link-only', async () => {
    const { adapter, requests } = setUp(() => ({
      body: {
        business_discovery: {
          username: 'northlight.studio',
          name: 'Northlight',
          media: { data: [igMedia], paging: { cursors: { after: 'QVF=' } } },
        },
      },
    }));
    const page = await adapter.fetchPosts(instagram, {
      sourceType: 'watchlist',
      watchedHandle: 'northlight.studio',
      limit: 10,
    });
    expect(page.items[0]).toMatchObject({
      feedSourceType: 'watchlist',
      replyCapability: 'deep_link_only',
      authorHandle: 'northlight.studio',
      authorDisplayName: 'Northlight',
    });
    expect(page.nextCursor).toBe('QVF=');
    expect(requests[0]?.path).toBe('graph.facebook.com/v27.0/178');
    expect(requests[0]?.params['fields']).toMatch(
      /^business_discovery\.username\(northlight\.studio\)\{username,name,media\.limit\(10\)\{id,/,
    );
  });

  it('leaves out posts from before the time asked for', async () => {
    const at = (id: string, timestamp: string) => ({ ...igMedia, id, timestamp });
    const data = [
      at('new', '2026-06-01T10:00:00+0000'),
      at('edge', '2026-05-29T12:00:00+0000'),
      at('old', '2026-05-29T11:59:59+0000'),
    ];
    const { adapter } = setUp(() => ({
      body: {
        business_discovery: { username: 'a', media: { data, paging: { cursors: { after: 'QVF=' } } } },
      },
    }));
    const watch = { sourceType: 'watchlist' as const, watchedHandle: 'a', limit: 10 };
    const page = await adapter.fetchPosts(instagram, { ...watch, since: '2026-05-29T12:00:00.000Z' });
    expect(page.items.map((post) => post.platformPostId)).toEqual(['new', 'edge']);
    expect(page.metrics.map((metric) => metric.postId)).toEqual(page.items.map((post) => post.id));
    // Everything on the next page is older still.
    expect(page.nextCursor).toBeNull();

    const all = await adapter.fetchPosts(instagram, watch);
    expect(all.items).toHaveLength(3);
    expect(all.nextCursor).toBe('QVF=');
  });

  it('does not let a handle or cursor alter the Business Discovery query', async () => {
    const { adapter, requests } = setUp(() => ({ body: { business_discovery: { username: 'a' } } }));
    const watch = { sourceType: 'watchlist' as const, limit: 10 };
    const bad = { ...watch, watchedHandle: 'a){id},me{email' };
    expect((await adapter.fetchPosts(instagram, bad)).items).toEqual([]);
    expect(requests).toHaveLength(0);
    await adapter.fetchPosts(instagram, { ...watch, watchedHandle: 'a', cursor: 'x){email' });
    expect(requests[0]?.params['fields']).not.toContain('email');
  });

  it('flattens comments and replies, and only reads its own posts', async () => {
    const { adapter, requests } = setUp(() => ({
      body: {
        data: [
          {
            id: 'c1',
            text: 'Nice',
            timestamp: '2026-06-01T10:01:00+0000',
            from: { id: '9', username: 'fan' },
            replies: {
              data: [{ id: 'c2', text: 'Thanks', timestamp: '2026-06-01T10:02:00+0000', username: 'me.ig' }],
            },
          },
        ],
      },
    }));
    const post = makePost('instagram', 'owned');
    const { items } = await adapter.fetchComments(instagram, post, { limit: 50 });
    expect(items.map((comment) => unifiedCommentSchema.parse(comment))).toEqual(items);
    expect(items[0]).toMatchObject({ authorHandle: 'fan', isOwn: false, parentCommentId: null });
    expect(items[1]).toMatchObject({ isOwn: true, parentCommentId: items[0]?.id });

    for (const source of ['mention', 'watchlist'] as const) {
      const other = makePost('instagram', source);
      expect((await adapter.fetchComments(instagram, other, { limit: 50 })).items).toEqual([]);
    }
    expect(requests).toHaveLength(1);
  });
});

describe('LiveMetaAdapter on Facebook', () => {
  it('maps Page posts, tagged posts and comments', async () => {
    const { adapter, requests } = setUp(({ path }) =>
      path.endsWith('/comments')
        ? {
            body: {
              data: [
                { id: 'c1', message: 'Hi', created_time: '2026-06-01T10:01:00+0000', from: { id: '42', name: 'Ann B' } },
                { id: 'c2', message: 'Hey', created_time: '2026-06-01T10:02:00+0000', from: { id: '555', name: 'My Page' }, parent: { id: 'c1' } },
                { id: 'c3', created_time: '2026-06-01T10:03:00+0000' },
              ],
            },
          }
        : {
            body: {
              data: [
                {
                  id: '555_1',
                  message: 'Hello',
                  created_time: '2026-06-01T10:00:00+0000',
                  permalink_url: 'https://www.facebook.com/555/posts/1',
                  from: { id: '42', name: 'Ann B' },
                  attachments: { data: [{ media_type: 'photo', media: { image: { src: 'https://cdn.example/1.jpg' } } }] },
                  shares: { count: 4 },
                  reactions: { summary: { total_count: 8 } },
                  comments: { summary: { total_count: 3 } },
                },
              ],
            },
          },
    );
    const owned = await adapter.fetchPosts(facebook, { sourceType: 'owned', limit: 20 });
    expect(unifiedPostSchema.parse(owned.items[0])).toEqual(owned.items[0]);
    expect(owned.items[0]).toMatchObject({ authorHandle: 'mypage', mediaType: 'image' });
    expect(owned.metrics[0]).toMatchObject({ likes: 8, comments: 3, shares: 4 });
    const tagged = await adapter.fetchPosts(facebook, { sourceType: 'mention', limit: 20 });
    expect(tagged.items[0]).toMatchObject({ authorHandle: '42', authorDisplayName: 'Ann B' });
    expect(requests.map(({ path }) => path.split('/').at(-1))).toEqual(['posts', 'tagged']);

    const { items } = await adapter.fetchComments(facebook, makePost('facebook', 'owned'), { limit: 50 });
    expect(items.map((comment) => unifiedCommentSchema.parse(comment))).toEqual(items);
    expect(items[1]).toMatchObject({ isOwn: true, authorHandle: 'mypage', parentCommentId: items[0]?.id });
    expect(items[2]).toMatchObject({ authorHandle: 'unknown', body: '(no text)' });
  });

  it('has no watchlist', async () => {
    const { adapter, requests } = setUp(() => ({}));
    const page = await adapter.fetchPosts(facebook, { sourceType: 'watchlist', watchedHandle: 'a', limit: 5 });
    expect(page.items).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe('LiveMetaAdapter on Threads', () => {
  const threadsPost = {
    id: 't1',
    media_type: 'TEXT_POST',
    permalink: 'https://www.threads.com/@a/post/t1',
    username: 'a',
    text: 'Hello',
    timestamp: '2026-06-01T10:00:00+0000',
  };

  it.each([
    ['owned', '/901/threads', 'me.th', 'inline_api'],
    ['mention', '/901/mentions', 'a', 'inline_api'],
    ['watchlist', '/profile_posts', 'a', 'deep_link_only'],
  ] as const)('maps %s posts', async (sourceType, edge, authorHandle, replyCapability) => {
    const { adapter, requests } = setUp(() => ({
      body: { data: [threadsPost, { ...threadsPost, id: 't2', media_type: 'REPOST_FACADE' }] },
    }));
    const page = await adapter.fetchPosts(threads, { sourceType, watchedHandle: 'a', limit: 20 });
    expect(page.items).toHaveLength(1);
    expect(unifiedPostSchema.parse(page.items[0])).toEqual(page.items[0]);
    expect(page.items[0]).toMatchObject({ authorHandle, replyCapability, mediaType: 'text' });
    expect(requests[0]?.path).toBe(`graph.threads.com/v1.0${edge}`);
    // The Facebook app's secret must not be used for another app's API.
    expect(requests[0]?.params).not.toHaveProperty('appsecret_proof');
  });

  it('maps a conversation', async () => {
    const { adapter } = setUp(() => ({
      body: {
        data: [
          { id: 'r1', text: 'Hi', username: 'fan', timestamp: '2026-06-01T10:01:00+0000', replied_to: { id: 'p1' } },
          { id: 'r2', text: 'Yo', username: 'me.th', timestamp: '2026-06-01T10:02:00+0000', replied_to: { id: 'r1' }, is_reply_owned_by_me: true },
        ],
      },
    }));
    const { items } = await adapter.fetchComments(threads, makePost('threads', 'owned'), { limit: 50 });
    expect(items[0]).toMatchObject({ parentCommentId: null, isOwn: false });
    expect(items[1]).toMatchObject({ parentCommentId: items[0]?.id, isOwn: true });
  });

  it('prepares, waits, then publishes a reply', async () => {
    let checks = 0;
    const { adapter, requests, sleep } = setUp(({ path }) => {
      if (path.endsWith('/me/threads')) return { body: { id: 'container' } };
      if (path.endsWith('/threads_publish')) return { body: { id: 'reply' } };
      checks += 1;
      return { body: { status: checks < 3 ? 'IN_PROGRESS' : 'FINISHED' } };
    });
    const reply = await adapter.postReply(threads, { post: makePost('threads', 'owned'), body: 'Hi' });
    expect(reply.platformCommentId).toBe('reply');
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(requests[0]?.params).toMatchObject({ media_type: 'TEXT', text: 'Hi', reply_to_id: 'p1' });
    expect(requests.at(-1)).toMatchObject({
      path: 'graph.threads.com/v1.0/901/threads_publish',
      params: { creation_id: 'container' },
    });
  });

  it('repeats only the publish step after a timeout, with the same container', async () => {
    let publishes = 0;
    const { adapter, requests } = setUp(({ path }) => {
      if (path.endsWith('/me/threads')) return { body: { id: 'container' } };
      if (!path.endsWith('/threads_publish')) return { body: { status: 'FINISHED' } };
      publishes += 1;
      if (publishes === 1) throw new HttpNetworkError('graph.threads.com');
      return { body: { id: 'reply' } };
    });
    await adapter.postReply(threads, { post: makePost('threads', 'owned'), body: 'Hi' });
    expect(requests.filter(({ path }) => path.endsWith('/me/threads'))).toHaveLength(1);
    expect(publishes).toBe(2);
  });

  it.each([
    ['400', (): FakeReply => ({ status: 400, body: { error: { code: 100, message: 'No' } } })],
    ['401', (): FakeReply => ({ status: 401 })],
    ['429', (): FakeReply => ({ status: 429 })],
    ['503', (): FakeReply => ({ status: 503 })],
    ['a timeout', (): FakeReply => { throw new HttpNetworkError('graph.threads.com'); }],
  ])('keeps the outcome unknown if repeating the publish step ends in %s', async (_name, second) => {
    let publishes = 0;
    const { adapter, requests } = setUp(({ path }) => {
      if (path.endsWith('/me/threads')) return { body: { id: 'container' } };
      if (!path.endsWith('/threads_publish')) return { body: { status: 'FINISHED' } };
      publishes += 1;
      if (publishes === 1) throw new HttpNetworkError('graph.threads.com');
      return second();
    });
    const post = makePost('threads', 'owned');
    const attempt = adapter.postReply(threads, { post, body: 'Hi' });
    await expect(attempt).rejects.toBeInstanceOf(ReplyOutcomeUnknownError);
    await expect(attempt).rejects.toMatchObject({ externalUrl: post.externalUrl });
    expect(publishes).toBe(2);
    expect(requests.filter(({ path }) => path.endsWith('/me/threads'))).toHaveLength(1);
  });

  it('still reports a refusal of the first publish as definite', async () => {
    const attempt = setUp(({ path }) => {
      if (path.endsWith('/me/threads')) return { body: { id: 'container' } };
      if (!path.endsWith('/threads_publish')) return { body: { status: 'FINISHED' } };
      return { status: 429 };
    }).adapter.postReply(threads, { post: makePost('threads', 'owned'), body: 'Hi' });
    await expect(attempt).rejects.toBeInstanceOf(RateLimitError);
  });

  it('knows nothing was published if preparing the reply fails', async () => {
    const lost = setUp(() => {
      throw new HttpNetworkError('graph.threads.com');
    }).adapter.postReply(threads, { post: makePost('threads', 'owned'), body: 'Hi' });
    await expect(lost).rejects.toBeInstanceOf(AdapterError);
    await expect(lost).rejects.not.toBeInstanceOf(ReplyOutcomeUnknownError);

    const rejected = setUp(({ method }) => ({
      body: method === 'POST' ? { id: 'container' } : { status: 'ERROR', error_message: 'Too long' },
    })).adapter.postReply(threads, { post: makePost('threads', 'owned'), body: 'Hi' });
    await expect(rejected).rejects.toThrow('Too long');
  });
});

describe('LiveMetaAdapter replies', () => {
  it.each([
    ['instagram', 'owned', false, '/p1/comments', {}],
    ['instagram', 'owned', true, '/c1/replies', {}],
    ['instagram', 'mention', false, '/178/mentions', { media_id: 'p1' }],
    ['instagram', 'mention', true, '/178/mentions', { media_id: 'p1', comment_id: 'c1' }],
    ['facebook', 'owned', false, '/p1/comments', {}],
    ['facebook', 'mention', true, '/c1/comments', {}],
  ] as const)('on %s to %s (comment: %s) uses %s', async (platform, source, toComment, path, extra) => {
    const post = makePost(platform, source);
    const { adapter, requests } = setUp(() => ({ body: { id: 'new' } }));
    const parentComment = toComment ? makeParent(post) : null;
    const reply = await adapter.postReply(accounts[platform], { post, parentComment, body: 'Hi & bye' });
    expect(unifiedCommentSchema.parse(reply)).toEqual(reply);
    expect(reply).toMatchObject({ platformCommentId: 'new', isOwn: true, parentCommentId: parentComment?.id ?? null });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe(`graph.facebook.com/v27.0${path}`);
    expect(requests[0]?.params).toMatchObject({ message: 'Hi & bye', access_token: 'page-token', ...extra });
    // Credentials belong in the body of a POST, not in its URL.
    expect(requests[0]?.url).not.toContain('page-token');
  });

  it.each(['instagram', 'facebook', 'threads'] as const)(
    'refuses %s watchlist posts and other accounts before any request',
    async (platform) => {
      const { adapter, requests } = setUp(() => ({ body: { id: 'new' } }));
      const watched = makePost(platform, 'watchlist');
      for (const post of [watched, { ...watched, replyCapability: 'inline_api' as const }]) {
        const attempt = adapter.postReply(accounts[platform], { post, body: 'Hi' });
        await expect(attempt).rejects.toBeInstanceOf(ReplyNotSupportedError);
        await expect(attempt).rejects.toMatchObject({ externalUrl: post.externalUrl });
      }
      await expect(
        adapter.postReply(makeAccount(platform, 'other'), { post: makePost(platform, 'owned'), body: 'Hi' }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    ['a timeout', (): FakeReply => { throw new HttpNetworkError('graph.facebook.com'); }],
    ['a server error', (): FakeReply => ({ status: 500 })],
    ['a transient error', (): FakeReply => ({ status: 400, body: { error: { code: 2 } } })],
    ['success without an id', (): FakeReply => ({ body: {} })],
  ])('reports an unknown outcome after %s', async (_name, handler) => {
    await expect(
      setUp(handler).adapter.postReply(instagram, { post: makePost('instagram', 'owned'), body: 'Hi' }),
    ).rejects.toBeInstanceOf(ReplyOutcomeUnknownError);
  });
});

describe('LiveMetaAdapter errors', () => {
  const failWith = (reply: FakeReply) =>
    setUp(() => reply).adapter.fetchPosts(instagram, { sourceType: 'owned', limit: 5 });

  it.each([{ status: 401 }, { status: 400, body: { error: { code: 190, message: 'expired' } } }])(
    'maps an expired token: %j',
    async (reply) => {
      const attempt = failWith(reply);
      await expect(attempt).rejects.toBeInstanceOf(AuthExpiredError);
      await expect(attempt).rejects.toMatchObject({ connectedAccountId: instagram.id });
    },
  );

  const usage = JSON.stringify({ '178': [{ type: 'instagram', estimated_time_to_regain_access: 5 }] });
  it.each([
    [{ status: 429, headers: { 'retry-after': '10' } }, 10_000],
    [{ status: 400, body: { error: { code: 4 } } }, null],
    [{ status: 400, body: { error: { code: 80002 } }, headers: { 'x-business-use-case-usage': usage } }, 300_000],
  ])('maps a rate limit: %j', async (reply: FakeReply, retryAfterMs) => {
    const attempt = failWith(reply);
    await expect(attempt).rejects.toBeInstanceOf(RateLimitError);
    await expect(attempt).rejects.toMatchObject({ retryAfterMs });
  });

  it('passes on the reason, without credentials', async () => {
    const message = 'Bad call: access_token=page-token';
    await expect(failWith({ status: 400, body: { error: { code: 100, message } } })).rejects.toThrow(
      'Instagram refused the request (400): Bad call: access_token=[redacted]',
    );
  });
});
