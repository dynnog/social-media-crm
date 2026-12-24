import { z } from 'zod';
import {
  AdapterError,
  assertCanReply,
  assertParentOnPost,
  AuthExpiredError,
  RateLimitError,
  ReadBudgetExceededError,
  ReplyOutcomeUnknownError,
  SpendLimitError,
  type FollowingList,
  type FollowingQuery,
  type PageQuery,
  type PlatformAdapter,
  type PostPage,
  type PostQuery,
  type PostReplyRequest,
} from '../adapter.js';
import { stableId } from '../ids.js';
import { replyCapabilityFor } from '../reply-policy.js';
import type {
  ConnectedAccount,
  IsoTimestamp,
  MediaType,
  Page,
  Platform,
  UnifiedComment,
  UnifiedPost,
} from '../types.js';
import {
  HttpNetworkError,
  withQuery,
  type HttpClient,
  type HttpResponse,
  type Params,
} from './http-client.js';
import {
  commentText,
  describeUpstream,
  parseBody,
  toHandle,
  toIsoTimestamp,
  type AccessTokenProvider,
} from './live-shared.js';

const API = 'https://api.x.com/2';
const SEARCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** When X began to put the time into the ids of posts. */
const POST_ID_EPOCH_MS = 1_288_834_974_657;

const userSchema = z.object({ id: z.string(), username: z.string(), name: z.string() });
const count = z.number().int().nonnegative().optional();

const xPostSchema = z.object({
  id: z.string(),
  text: z.string(),
  created_at: z.string(),
  author_id: z.string().optional(),
  /** The full text of posts longer than 280 characters. */
  note_tweet: z.object({ text: z.string() }).optional(),
  attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
  referenced_tweets: z.array(z.object({ id: z.string(), type: z.string() })).optional(),
  public_metrics: z
    .object({
      like_count: count,
      reply_count: count,
      retweet_count: count,
      /** Newer name in parts of X's docs. Only read when `retweet_count` is missing. */
      repost_count: count,
      quote_count: count,
      impression_count: count,
    })
    .optional(),
});
type XPost = z.infer<typeof xPostSchema>;

const listSchema = z.object({
  // X leaves `data` out when there are no results.
  data: z.array(xPostSchema).default([]),
  includes: z
    .object({
      users: z.array(userSchema).default([]),
      media: z
        .array(
          z.object({
            media_key: z.string(),
            type: z.string(),
            url: z.string().optional(),
            preview_image_url: z.string().optional(),
          }),
        )
        .default([]),
    })
    .default({ users: [], media: [] }),
  meta: z.object({ next_token: z.string().optional() }).default({}),
});
type XList = z.infer<typeof listSchema>;

const followingSchema = z.object({
  data: z.array(userSchema.extend({ description: z.string().optional() })).default([]),
  meta: z.object({ next_token: z.string().optional() }).default({}),
});

const problemSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  detail: z.string().optional(),
});

const POST_FIELDS = {
  'tweet.fields': 'created_at,public_metrics,referenced_tweets,attachments,note_tweet',
  'user.fields': 'username,name',
};
/** Goes with the `attachments.media_keys` expansion, which leaves out URLs by default. */
const MEDIA_FIELDS = { 'media.fields': 'url,preview_image_url' };

export interface LiveXAdapterOptions {
  http: HttpClient;
  accessTokenFor: AccessTokenProvider;
  now?: () => Date;
}

/**
 * X API v2. X bills for every item it returns, so all reads need a `budget` and
 * are counted against it: each post, and each author profile sent along with them.
 */
export class LiveXAdapter implements PlatformAdapter {
  readonly platforms = ['x'] as const satisfies readonly Platform[];

  readonly #options: LiveXAdapterOptions;
  /** Looking up a user costs a read, and ids never change. */
  readonly #userIds = new Map<string, z.infer<typeof userSchema>>();

  constructor(options: LiveXAdapterOptions) {
    this.#options = options;
  }

  async fetchPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    const params = {
      ...POST_FIELDS,
      ...MEDIA_FIELDS,
      pagination_token: query.cursor ?? undefined,
    };
    const self = { id: account.platformAccountId, username: account.handle, name: account.displayName };

    if (query.sourceType === 'mention') {
      const list = await this.list(account, `/users/${self.id}/mentions`, query, {
        params: {
          ...params,
          since_id: query.sinceId,
          expansions: 'author_id,attachments.media_keys',
        },
        withAuthors: true,
        minimum: 5,
        cursorParam: 'pagination_token',
      });
      return this.toPage(account, query, list, null);
    }

    const author =
      query.sourceType === 'owned' ? self : await this.findUser(account, query);
    if (!author) return { items: [], nextCursor: null, metrics: [] };
    const list = await this.list(account, `/users/${author.id}/tweets`, query, {
      params: {
        ...params,
        // X does not say which of the two wins. So an id from before `since` is left out,
        // because it could bring back, and bill, all the posts in between.
        since_id: query.since && isOlder(query.sinceId, query.since) ? undefined : query.sinceId,
        start_time: query.since && toStartTime(query.since),
        expansions: 'attachments.media_keys',
        exclude: 'replies,retweets',
      },
      withAuthors: false,
      minimum: 5,
      cursorParam: 'pagination_token',
    });
    return this.toPage(account, query, list, author);
  }

  async fetchComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    // Recent search only covers a week, so asking about older posts would find nothing.
    if (this.now().getTime() - Date.parse(post.publishedAt) >= SEARCH_WINDOW_MS) {
      return { items: [], nextCursor: null };
    }
    const list = await this.list(account, '/tweets/search/recent', query, {
      params: {
        ...POST_FIELDS,
        query: `conversation_id:${post.platformPostId}`,
        expansions: 'author_id',
      },
      withAuthors: true,
      minimum: 10,
      cursorParam: 'next_token',
    });
    const users = new Map(list.includes.users.map((user) => [user.id, user]));
    const items = list.data
      .filter((reply) => reply.id !== post.platformPostId)
      .map((reply): UnifiedComment => {
        const author = users.get(reply.author_id ?? '');
        const parentId = reply.referenced_tweets?.find((ref) => ref.type === 'replied_to')?.id;
        return {
          id: stableId('comment', post.id, reply.id),
          postId: post.id,
          parentCommentId:
            parentId && parentId !== post.platformPostId
              ? stableId('comment', post.id, parentId)
              : null,
          platform: 'x',
          platformCommentId: reply.id,
          body: commentText(reply.note_tweet?.text ?? reply.text),
          authorHandle: toHandle(author?.username, reply.author_id),
          authorDisplayName: author?.name || 'Unknown',
          isOwn: reply.author_id === account.platformAccountId,
          publishedAt: toIsoTimestamp('x', reply.created_at),
        };
      });
    return { items, nextCursor: list.meta.next_token ?? null };
  }

  async fetchFollowing(account: ConnectedAccount, query: FollowingQuery): Promise<FollowingList> {
    if (!query.budget) throw new AdapterError('x', 'Reading from X requires a read budget');
    const granted = await query.budget.reserve(query.limit, 1);
    if (granted === null) return { accounts: [], budgetLimited: true };
    const response = await this.read(
      account,
      `/users/${account.platformAccountId}/following`,
      { max_results: granted, 'user.fields': 'name,username,description' },
      query,
      granted,
      true,
      'Reconnect this X account first. Its login is from before this app could ask for whom you follow.',
    );
    const { data, meta } = parseBody('x', followingSchema, response.body);
    // Fewer than were paid for, and no more pages: that was everyone, not the budget's doing.
    const isEveryone = data.length < granted && meta.next_token === undefined;
    await query.budget.release(Math.max(granted - data.length, 0));
    return {
      accounts: data.map((user) => ({
        handle: toHandle(user.username),
        displayName: user.name.trim() || user.username,
        bio: user.description?.trim() ?? '',
      })),
      budgetLimited: granted < query.limit && !isEveryone,
    };
  }

  async postReply(account: ConnectedAccount, request: PostReplyRequest): Promise<UnifiedComment> {
    const { post, parentComment = null, body } = request;
    assertCanReply(account, post);
    assertParentOnPost(parentComment, post);

    const token = await this.#options.accessTokenFor(account);
    let response: HttpResponse;
    try {
      response = await this.#options.http({
        method: 'POST',
        url: `${API}/tweets`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: body,
          reply: { in_reply_to_tweet_id: parentComment?.platformCommentId ?? post.platformPostId },
        }),
      });
    } catch (error) {
      throw new ReplyOutcomeUnknownError(post, { cause: error });
    }
    if (response.status >= 500) throw new ReplyOutcomeUnknownError(post);
    if (response.status >= 300) throw this.toError(account, response);

    const created = z.object({ data: z.object({ id: z.string() }) }).safeParse(response.body);
    // X accepted it, so without an id the reply is live but cannot be recorded.
    if (!created.success) throw new ReplyOutcomeUnknownError(post);
    const { id } = created.data.data;
    return {
      id: stableId('comment', post.id, id),
      postId: post.id,
      parentCommentId: parentComment?.id ?? null,
      platform: 'x',
      platformCommentId: id,
      body,
      authorHandle: account.handle,
      authorDisplayName: account.displayName,
      isOwn: true,
      publishedAt: this.now().toISOString(),
    };
  }

  private now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  private async findUser(account: ConnectedAccount, query: PostQuery) {
    const handle = query.watchedHandle ?? '';
    if (!/^\w{1,20}$/.test(handle)) return null;
    const known = this.#userIds.get(handle);
    if (known) return known;

    const response = await this.read(account, `/users/by/username/${handle}`, {}, query, 1);
    // Renamed and deleted accounts are reported as an error next to the missing data.
    const { data } = parseBody('x', z.object({ data: userSchema.optional() }), response.body);
    if (data) this.#userIds.set(handle, data);
    await query.budget?.release(data ? 0 : 1);
    return data ?? null;
  }

  private async list(
    account: ConnectedAccount,
    path: string,
    query: PageQuery,
    options: {
      params: Params;
      /** Author profiles come back with the posts and count as reads too. */
      withAuthors: boolean;
      /** Smallest page X accepts. */
      minimum: number;
      cursorParam: 'pagination_token' | 'next_token';
    },
  ): Promise<XList> {
    const readsPerPost = options.withAuthors ? 2 : 1;
    const wanted = Math.min(Math.max(query.limit, options.minimum), 100);
    const reserved = await this.reserve(
      query,
      wanted * readsPerPost,
      options.minimum * readsPerPost,
    );
    const response = await this.read(
      account,
      path,
      {
        ...options.params,
        max_results: Math.floor(reserved / readsPerPost),
        [options.cursorParam]: query.cursor ?? undefined,
      },
      query,
      reserved,
      true,
    );
    const list = parseBody('x', listSchema, response.body);
    const used = list.data.length + list.includes.users.length;
    await query.budget?.release(Math.max(reserved - used, 0));
    return list;
  }

  private async reserve(query: Pick<PageQuery, 'budget'>, wanted: number, minimum: number): Promise<number> {
    if (!query.budget) throw new AdapterError('x', 'Reading from X requires a read budget');
    const reserved = await query.budget.reserve(wanted, minimum);
    if (reserved === null) throw new ReadBudgetExceededError('x');
    return reserved;
  }

  /** Sends a read whose cost is reserved first, unless the caller already did. */
  private async read(
    account: ConnectedAccount,
    path: string,
    params: Params,
    query: Pick<PageQuery, 'budget'>,
    cost: number,
    alreadyReserved = false,
    /** What to say if the login does not allow this. */
    ifForbidden?: string,
  ): Promise<HttpResponse> {
    if (!alreadyReserved) await this.reserve(query, cost, cost);
    let response: HttpResponse;
    try {
      const token = await this.#options.accessTokenFor(account);
      response = await this.#options.http({
        method: 'GET',
        url: withQuery(`${API}${path}`, params),
        headers: { authorization: `Bearer ${token}` },
      });
    } catch (error) {
      // After a timeout X may still have billed the read, so only then is it kept.
      if (!(error instanceof HttpNetworkError)) await query.budget?.release(cost);
      if (error instanceof HttpNetworkError) {
        throw new AdapterError('x', "Couldn't reach X", { cause: error });
      }
      throw error;
    }
    if (response.status >= 300) {
      await query.budget?.release(cost);
      if (response.status === 403 && ifForbidden) throw new AdapterError('x', ifForbidden);
      throw this.toError(account, response);
    }
    return response;
  }

  private toError(account: ConnectedAccount, response: HttpResponse): AdapterError {
    const problem = problemSchema.safeParse(response.body).data ?? {};
    if (/credits-depleted|spend-cap-reached|usage-capped/.test(problem.type ?? '')) {
      return new SpendLimitError('x');
    }
    switch (response.status) {
      case 401:
        return new AuthExpiredError('x', account.id);
      case 402:
        return new SpendLimitError('x');
      case 429:
        return new RateLimitError('x', this.retryAfter(response));
      default:
        return new AdapterError(
          'x',
          `X refused the request (${response.status}): ${describeUpstream(problem.detail ?? problem.title)}`,
        );
    }
  }

  private retryAfter(response: HttpResponse): number | null {
    const seconds = Number(response.header('retry-after') ?? Number.NaN);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const resetsAt = Number(response.header('x-rate-limit-reset') ?? Number.NaN);
    if (Number.isFinite(resetsAt)) return Math.max(resetsAt * 1000 - this.now().getTime(), 0);
    return null;
  }

  private toPage(
    account: ConnectedAccount,
    query: PostQuery,
    list: XList,
    /** `null` when every post has its own author. */
    onlyAuthor: z.infer<typeof userSchema> | null,
  ): PostPage {
    const users = new Map(list.includes.users.map((user) => [user.id, user]));
    const media = new Map(list.includes.media.map((item) => [item.media_key, item]));
    const capturedAt = this.now().toISOString();

    const items = list.data.map((source): UnifiedPost => {
      const author = onlyAuthor ?? users.get(source.author_id ?? '');
      const handle = toHandle(author?.username, source.author_id);
      const attached = (source.attachments?.media_keys ?? []).flatMap(
        (key) => media.get(key) ?? [],
      );
      return {
        id: stableId('post', account.id, source.id),
        connectedAccountId: account.id,
        platform: 'x',
        platformPostId: source.id,
        feedSourceType: query.sourceType,
        replyCapability: replyCapabilityFor(query.sourceType),
        externalUrl: `https://x.com/${handle}/status/${source.id}`,
        mediaType: toMediaType(attached.map((item) => item.type)),
        mediaUrls: attached.flatMap((item) => item.url ?? item.preview_image_url ?? []),
        title: null,
        body: source.note_tweet?.text ?? source.text,
        authorHandle: handle,
        authorDisplayName: author?.name || 'Unknown',
        publishedAt: toIsoTimestamp('x', source.created_at),
      };
    });
    const metrics = list.data.map((source) => toMetrics(account, source, capturedAt));
    return { items, nextCursor: list.meta.next_token ?? null, metrics };
  }
}

/** To the second, which is the form in X's documentation. */
const toStartTime = (since: IsoTimestamp): string => since.replace(/\.\d{3}Z$/, 'Z');

/** Whether a post is from before a time, going by its id. */
function isOlder(postId: string | undefined, time: IsoTimestamp): boolean {
  if (!postId || !/^\d+$/.test(postId)) return false;
  return Number(BigInt(postId) >> 22n) + POST_ID_EPOCH_MS < Date.parse(time);
}

function toMediaType(types: string[]): MediaType {
  if (types.length === 0) return 'text';
  if (types.some((type) => type !== 'photo')) return 'video';
  return types.length > 1 ? 'carousel' : 'image';
}

function toMetrics(account: ConnectedAccount, source: XPost, capturedAt: string) {
  const counts = source.public_metrics;
  const postId = stableId('post', account.id, source.id);
  const reposts = counts?.retweet_count ?? counts?.repost_count;
  const quotes = counts?.quote_count;
  return {
    id: stableId('metric', postId, capturedAt),
    connectedAccountId: account.id,
    postId,
    capturedAt,
    likes: counts?.like_count ?? null,
    comments: counts?.reply_count ?? null,
    shares: reposts === undefined && quotes === undefined ? null : (reposts ?? 0) + (quotes ?? 0),
    views: counts?.impression_count ?? null,
    followers: null,
  };
}
