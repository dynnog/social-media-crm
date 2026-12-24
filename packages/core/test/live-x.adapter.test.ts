import { describe, expect, it, vi } from 'vitest';
import {
  AdapterError,
  AuthExpiredError,
  buildXReplyIntentUrl,
  HttpNetworkError,
  LiveXAdapter,
  manualReplyUrl,
  RateLimitError,
  ReadBudgetExceededError,
  ReplyNotSupportedError,
  ReplyOutcomeUnknownError,
  SpendLimitError,
  unifiedCommentSchema,
  unifiedPostSchema,
  type FeedSourceType,
  type PostQuery,
  type ReadBudget,
} from '../src/index.js';
import { makeAccount } from './fixtures.js';
import { fakeHttp, type FakeReply, type SeenRequest } from './support/fake-http.js';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const account = makeAccount('x', '1000', { handle: 'me', displayName: 'Me' });

const xPost = (id: string, extra: object = {}) => ({
  id,
  text: `Post ${id}`,
  created_at: '2026-06-01T10:00:00.000Z',
  public_metrics: {
    like_count: 5,
    reply_count: 2,
    retweet_count: 3,
    quote_count: 1,
    impression_count: 90,
  },
  ...extra,
});
const fan = { id: '2000', username: 'FanAccount', name: 'A Fan' };

function makeBudget(total = 1_000) {
  let left = total;
  const budget: ReadBudget = {
    reserve: vi.fn(async (wanted: number, minimum: number) => {
      const granted = Math.min(wanted, left);
      if (granted < minimum) return null;
      left -= granted;
      return granted;
    }),
    release: vi.fn(async (unused: number) => {
      left += unused;
    }),
  };
  return { budget, used: () => total - left };
}

function setUp(handler: (request: SeenRequest) => FakeReply) {
  const { http, requests } = fakeHttp(handler);
  const accessTokenFor = vi.fn(async () => 'token-1');
  const adapter = new LiveXAdapter({ http, accessTokenFor, now: () => NOW });
  return { adapter, requests, accessTokenFor };
}

const query = (sourceType: FeedSourceType, extra: Partial<PostQuery> = {}): PostQuery => ({
  sourceType,
  limit: 20,
  budget: makeBudget().budget,
  ...extra,
});

async function onePost(sourceType: FeedSourceType) {
  const { adapter } = setUp(({ path }) =>
    path.includes('/by/username/')
      ? { body: { data: fan } }
      : { body: { data: [xPost('77', { author_id: fan.id })], includes: { users: [fan] } } },
  );
  const { items } = await adapter.fetchPosts(account, query(sourceType, { watchedHandle: 'fan' }));
  const post = items[0];
  if (!post) throw new Error('No post');
  return post;
}

describe('LiveXAdapter reading posts', () => {
  it('maps own posts, their media and metrics', async () => {
    const { adapter, requests } = setUp(() => ({
      body: {
        data: [
          xPost('10', { attachments: { media_keys: ['m1'] }, note_tweet: { text: 'The long text' } }),
          xPost('9'),
        ],
        includes: { media: [{ media_key: 'm1', type: 'photo', url: 'https://img.example/1.jpg' }] },
        meta: { next_token: 'next' },
      },
    }));
    const page = await adapter.fetchPosts(account, query('owned'));

    for (const post of page.items) expect(unifiedPostSchema.parse(post)).toEqual(post);
    expect(page.items[0]).toMatchObject({
      platformPostId: '10',
      feedSourceType: 'owned',
      replyCapability: 'inline_api',
      externalUrl: 'https://x.com/me/status/10',
      mediaType: 'image',
      mediaUrls: ['https://img.example/1.jpg'],
      body: 'The long text',
      authorHandle: 'me',
    });
    expect(page.items[1]?.mediaType).toBe('text');
    expect(page.metrics[0]).toMatchObject({ likes: 5, comments: 2, shares: 4, views: 90 });
    expect(page.nextCursor).toBe('next');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: 'api.x.com/2/users/1000/tweets',
      headers: { authorization: 'Bearer token-1' },
      params: { max_results: '20', exclude: 'replies,retweets' },
    });
  });

  it('maps mentions with their author and passes paging on', async () => {
    const { adapter, requests } = setUp(() => ({
      body: { data: [xPost('11', { author_id: fan.id })], includes: { users: [fan] } },
    }));
    const page = await adapter.fetchPosts(
      account,
      query('mention', { sinceId: '5', cursor: 'page2' }),
    );
    expect(page.items[0]).toMatchObject({
      feedSourceType: 'mention',
      replyCapability: 'inline_api',
      authorHandle: 'fanaccount',
      authorDisplayName: 'A Fan',
      externalUrl: 'https://x.com/fanaccount/status/11',
    });
    expect(page.nextCursor).toBeNull();
    expect(requests[0]).toMatchObject({
      path: 'api.x.com/2/users/1000/mentions',
      params: { since_id: '5', pagination_token: 'page2' },
    });
  });

  it('reads watchlist posts as link-only, looking each user up once', async () => {
    const { adapter, requests } = setUp(({ path }) =>
      path.includes('/by/username/') ? { body: { data: fan } } : { body: { data: [xPost('12')] } },
    );
    const { budget, used } = makeBudget();
    const watch = query('watchlist', { watchedHandle: 'fanaccount', budget });
    const { items } = await adapter.fetchPosts(account, watch);
    const post = items[0];
    if (!post) throw new Error('No post');
    expect(unifiedPostSchema.parse(post)).toEqual(post);
    expect(post.replyCapability).toBe('deep_link_only');
    expect(manualReplyUrl(post, 'Hi there')).toBe(buildXReplyIntentUrl('12', 'Hi there'));
    // One for the profile, one for the post.
    expect(used()).toBe(2);

    await adapter.fetchPosts(account, watch);
    expect(requests.filter(({ path }) => path.includes('/by/username/'))).toHaveLength(1);
  });

  it.each(['owned', 'mention', 'watchlist'] as const)(
    'asks for %s posts by the field names X uses, including media URLs',
    async (source) => {
      const { adapter, requests } = setUp(({ path }) =>
        path.includes('/by/username/') ? { body: { data: fan } } : { body: {} },
      );
      await adapter.fetchPosts(account, query(source, { watchedHandle: 'fan' }));
      const params = requests.at(-1)?.params;
      expect(params).toMatchObject({
        'tweet.fields': 'created_at,public_metrics,referenced_tweets,attachments,note_tweet',
        'media.fields': 'url,preview_image_url',
        expansions: expect.stringContaining('attachments.media_keys') as string,
      });
      expect(params).not.toHaveProperty(['post.fields']);
    },
  );

  it('uses the preview image of videos, which have no URL of their own', async () => {
    const { adapter } = setUp(() => ({
      body: {
        data: [xPost('10', { attachments: { media_keys: ['v1', 'p1'] } })],
        includes: {
          media: [
            { media_key: 'v1', type: 'video', preview_image_url: 'https://img.example/v.jpg' },
            { media_key: 'p1', type: 'photo', url: 'https://img.example/p.jpg' },
          ],
        },
      },
    }));
    const { items } = await adapter.fetchPosts(account, query('owned'));
    expect(items[0]).toMatchObject({
      mediaType: 'video',
      mediaUrls: ['https://img.example/v.jpg', 'https://img.example/p.jpg'],
    });
  });

  it.each([
    [{ retweet_count: 3, repost_count: 8 }, 3],
    [{ repost_count: 8 }, 8],
    [{}, null],
  ])('counts shares from %j', async (counts, shares) => {
    const { adapter } = setUp(() => ({ body: { data: [xPost('10', { public_metrics: counts })] } }));
    const { metrics } = await adapter.fetchPosts(account, query('owned'));
    expect(metrics[0]?.shares).toBe(shares);
  });

  it('returns nothing for unknown or invalid watched handles', async () => {
    const { adapter, requests } = setUp(() => ({ body: { errors: [{ title: 'Not Found' }] } }));
    expect((await adapter.fetchPosts(account, query('watchlist', { watchedHandle: 'gone' }))).items).toEqual([]);
    const bad = query('watchlist', { watchedHandle: 'a/../../tweets' });
    expect((await adapter.fetchPosts(account, bad)).items).toEqual([]);
    expect(requests).toHaveLength(1);
  });
});

describe('LiveXAdapter with a time window', () => {
  const SINCE = '2026-05-29T12:00:00.000Z';
  /** Ids of posts carry the time in the bits above the 22nd. */
  const idAt = (time: string) => String(BigInt(Date.parse(time) - 1_288_834_974_657) << 22n);
  const paramsFor = async (extra: Partial<PostQuery>, source: FeedSourceType = 'watchlist') => {
    const { adapter, requests } = setUp(({ path }) =>
      path.includes('/by/username/') ? { body: { data: fan } } : { body: {} },
    );
    await adapter.fetchPosts(account, query(source, { watchedHandle: 'fan', ...extra }));
    return requests.at(-1)?.params;
  };

  it('asks X for nothing older, so that it is not billed', async () => {
    expect(await paramsFor({ since: SINCE })).toMatchObject({ start_time: '2026-05-29T12:00:00Z' });
    expect(await paramsFor({})).not.toHaveProperty('start_time');
    expect(await paramsFor({}, 'owned')).not.toHaveProperty('start_time');
  });

  it('only goes on from the last post if that lies in the window', async () => {
    const newer = idAt('2026-05-30T00:00:00.000Z');
    const older = idAt('2026-05-20T00:00:00.000Z');
    expect(await paramsFor({ since: SINCE, sinceId: newer })).toMatchObject({
      start_time: '2026-05-29T12:00:00Z',
      since_id: newer,
    });
    expect(await paramsFor({ since: SINCE, sinceId: older })).not.toHaveProperty('since_id');
    expect(await paramsFor({ sinceId: older })).toMatchObject({ since_id: older });
  });
});

describe('LiveXAdapter following', () => {
  const people = Array.from({ length: 3 }, (_, index) => ({
    id: String(index),
    username: `Person${index}`,
    name: index === 1 ? ' ' : `Person ${index}`,
    ...(index === 0 && { description: ' Writes things. ' }),
  }));

  it('reads whom the account follows, and pays only for those returned', async () => {
    const { adapter, requests } = setUp(() => ({ body: { data: people, meta: { next_token: 'x' } } }));
    const { budget, used } = makeBudget();
    expect(await adapter.fetchFollowing(account, { limit: 50, budget })).toEqual({
      accounts: [
        { handle: 'person0', displayName: 'Person 0', bio: 'Writes things.' },
        { handle: 'person1', displayName: 'Person1', bio: '' },
        { handle: 'person2', displayName: 'Person 2', bio: '' },
      ],
      budgetLimited: false,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'GET',
      path: 'api.x.com/2/users/1000/following',
      headers: { authorization: 'Bearer token-1' },
      params: { max_results: '50', 'user.fields': 'name,username,description' },
    });
    expect(used()).toBe(3);
  });

  it('reads no more than the budget allows, down to nothing', async () => {
    const { adapter, requests } = setUp(({ params }) => ({
      body: { data: people.slice(0, Number(params['max_results'])) },
    }));
    const { budget, used } = makeBudget(2);
    const first = await adapter.fetchFollowing(account, { limit: 50, budget });
    expect(first).toMatchObject({ accounts: [{}, {}], budgetLimited: true });
    expect(requests[0]?.params['max_results']).toBe('2');
    expect(used()).toBe(2);

    expect(await adapter.fetchFollowing(account, { limit: 50, budget })).toEqual({
      accounts: [],
      budgetLimited: true,
    });
    expect(requests).toHaveLength(1);
    await expect(adapter.fetchFollowing(account, { limit: 1 })).rejects.toThrow('read budget');
  });

  it('does not blame the budget when it left room for everyone', async () => {
    const limited = async (count: number, meta: object = {}) => {
      const data = Array.from({ length: count }, (_, index) => ({
        id: String(index),
        username: `p${index}`,
        name: 'P',
      }));
      const { adapter } = setUp(() => ({ body: { data, meta } }));
      const { budget } = makeBudget(20);
      return (await adapter.fetchFollowing(account, { limit: 50, budget })).budgetLimited;
    };
    expect(await limited(8)).toBe(false);
    expect(await limited(20)).toBe(true);
    // X leaves suspended accounts out of a page, so it can be short and still not the last.
    expect(await limited(18, { next_token: 'more' })).toBe(true);
  });

  it('accepts following nobody, and gives back what a refusal did not cost', async () => {
    const empty = setUp(() => ({ body: { meta: { result_count: 0 } } }));
    const { budget, used } = makeBudget();
    expect((await empty.adapter.fetchFollowing(account, { limit: 5, budget })).accounts).toEqual([]);
    const statuses = [
      [401, AuthExpiredError],
      [402, SpendLimitError],
      [429, RateLimitError],
    ] as const;
    for (const [status, error] of statuses) {
      const { adapter } = setUp(() => ({ status }));
      await expect(adapter.fetchFollowing(account, { limit: 5, budget })).rejects.toThrow(error);
    }
    const { adapter } = setUp(() => ({ status: 403 }));
    await expect(adapter.fetchFollowing(account, { limit: 5, budget })).rejects.toThrow(/Reconnect/);
    expect(used()).toBe(0);
  });
});

describe('LiveXAdapter comments', () => {
  it('maps a thread, linking nested replies and own replies', async () => {
    const post = await onePost('owned');
    const { adapter, requests } = setUp(() => ({
      body: {
        data: [
          { ...xPost('77'), author_id: '1000' },
          { ...xPost('80', { note_tweet: { text: 'A long reply' } }), author_id: fan.id, referenced_tweets: [{ type: 'replied_to', id: '77' }] },
          { ...xPost('81'), author_id: '1000', referenced_tweets: [{ type: 'replied_to', id: '80' }] },
        ],
        includes: { users: [fan, { id: '1000', username: 'me', name: 'Me' }] },
      },
    }));
    const { items } = await adapter.fetchComments(account, post, query('owned'));
    expect(items.map((comment) => unifiedCommentSchema.parse(comment))).toEqual(items);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      parentCommentId: null,
      isOwn: false,
      authorHandle: 'fanaccount',
      body: 'A long reply',
    });
    expect(items[1]).toMatchObject({ parentCommentId: items[0]?.id, isOwn: true });
    expect(requests[0]).toMatchObject({
      path: 'api.x.com/2/tweets/search/recent',
      params: {
        query: 'conversation_id:77',
        'tweet.fields': 'created_at,public_metrics,referenced_tweets,attachments,note_tweet',
      },
    });
    expect(requests[0]?.params).not.toHaveProperty(['post.fields']);
  });

  it('does not pay to search for threads older than a week', async () => {
    const post = { ...(await onePost('owned')), publishedAt: '2026-05-25T11:59:59.000Z' };
    const { adapter, requests } = setUp(() => ({ body: {} }));
    expect((await adapter.fetchComments(account, post, query('owned'))).items).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe('LiveXAdapter read accounting', () => {
  it('counts posts and profiles, and gives back the rest', async () => {
    const { adapter } = setUp(() => ({
      body: {
        data: [xPost('1', { author_id: fan.id }), xPost('2', { author_id: fan.id })],
        includes: { users: [fan] },
      },
    }));
    const { budget, used } = makeBudget();
    await adapter.fetchPosts(account, query('mention', { budget }));
    expect(budget.reserve).toHaveBeenCalledWith(40, 10);
    expect(used()).toBe(3);
  });

  it('asks for a smaller page when little is left, and for nothing below the minimum', async () => {
    const { adapter, requests } = setUp(() => ({ body: {} }));
    await adapter.fetchPosts(account, query('owned', { budget: makeBudget(7).budget }));
    expect(requests[0]?.params['max_results']).toBe('7');

    await expect(
      adapter.fetchPosts(account, query('owned', { budget: makeBudget(4).budget })),
    ).rejects.toBeInstanceOf(ReadBudgetExceededError);
    await expect(
      adapter.fetchPosts(account, { sourceType: 'owned', limit: 5 }),
    ).rejects.toBeInstanceOf(AdapterError);
    expect(requests).toHaveLength(1);
  });

  it('keeps the reservation only when X may have billed an unanswered read', async () => {
    const refused = makeBudget();
    await expect(
      setUp(() => ({ status: 429 })).adapter.fetchPosts(
        account,
        query('owned', { budget: refused.budget }),
      ),
    ).rejects.toThrow();
    expect(refused.used()).toBe(0);

    const lost = makeBudget();
    await expect(
      setUp(() => {
        throw new HttpNetworkError('api.x.com');
      }).adapter.fetchPosts(account, query('owned', { budget: lost.budget })),
    ).rejects.toBeInstanceOf(AdapterError);
    expect(lost.used()).toBe(20);
  });
});

describe('LiveXAdapter errors', () => {
  const failWith = (reply: FakeReply) =>
    setUp(() => reply).adapter.fetchPosts(account, query('owned'));

  it('maps an expired token', async () => {
    await expect(failWith({ status: 401 })).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it.each([
    [{ 'retry-after': '30' }, 30_000],
    [{ 'x-rate-limit-reset': String(NOW.getTime() / 1000 + 90) }, 90_000],
    [{}, null],
  ])('maps a rate limit with headers %j', async (headers, retryAfterMs) => {
    const attempt = failWith({ status: 429, headers });
    await expect(attempt).rejects.toBeInstanceOf(RateLimitError);
    await expect(attempt).rejects.toMatchObject({ retryAfterMs });
  });

  it.each([
    { status: 402 },
    { status: 403, body: { type: 'https://api.x.com/2/problems/spend-cap-reached' } },
    { status: 429, body: { type: 'https://api.x.com/2/problems/usage-capped' } },
  ])('maps exhausted credits: %j', async (reply) => {
    await expect(failWith(reply)).rejects.toBeInstanceOf(SpendLimitError);
  });

  it('passes on the reason, without credentials', async () => {
    const detail = 'No access. Bearer abcdefghijklmnopqrstuvwxyz';
    const attempt = failWith({ status: 403, body: { detail } });
    await expect(attempt).rejects.toThrow('X refused the request (403): No access. Bearer [redacted]');
  });

  it('rejects responses it does not understand', async () => {
    await expect(failWith({ body: { data: 'nope' } })).rejects.toBeInstanceOf(AdapterError);
  });
});

describe('LiveXAdapter replies', () => {
  it.each(['owned', 'mention'] as const)('replies to %s posts', async (source) => {
    const post = await onePost(source);
    const { adapter, requests } = setUp(() => ({ status: 201, body: { data: { id: '99', text: 'Hi' } } }));
    const reply = await adapter.postReply(account, { post, body: 'Hi' });
    expect(unifiedCommentSchema.parse(reply)).toEqual(reply);
    expect(reply).toMatchObject({ platformCommentId: '99', isOwn: true, parentCommentId: null });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: 'api.x.com/2/tweets',
      params: { text: 'Hi', reply: { in_reply_to_tweet_id: '77' } },
    });
  });

  it('refuses watchlist posts before any request, even if mislabelled', async () => {
    const post = await onePost('watchlist');
    const { adapter, requests, accessTokenFor } = setUp(() => ({ status: 201 }));
    for (const attempted of [post, { ...post, replyCapability: 'inline_api' as const }]) {
      const attempt = adapter.postReply(account, { post: attempted, body: 'Hi' });
      await expect(attempt).rejects.toBeInstanceOf(ReplyNotSupportedError);
      await expect(attempt).rejects.toMatchObject({ manualReplyUrl: buildXReplyIntentUrl('77') });
    }
    expect(requests).toHaveLength(0);
    expect(accessTokenFor).not.toHaveBeenCalled();
  });

  it.each([
    ['a timeout', (): FakeReply => { throw new HttpNetworkError('api.x.com'); }],
    ['a server error', (): FakeReply => ({ status: 503 })],
    ['success without an id', (): FakeReply => ({ status: 201, body: {} })],
  ])('reports an unknown outcome after %s', async (_name, handler) => {
    const post = await onePost('owned');
    await expect(
      setUp(handler).adapter.postReply(account, { post, body: 'Hi' }),
    ).rejects.toBeInstanceOf(ReplyOutcomeUnknownError);
  });

  it('reports a refusal as definite', async () => {
    const post = await onePost('owned');
    const attempt = setUp(() => ({ status: 403, body: { detail: 'Duplicate' } })).adapter.postReply(
      account,
      { post, body: 'Hi' },
    );
    await expect(attempt).rejects.toThrow('Duplicate');
    await expect(attempt).rejects.not.toBeInstanceOf(ReplyOutcomeUnknownError);
  });
});
