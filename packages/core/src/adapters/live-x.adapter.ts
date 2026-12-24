import { z } from 'zod';
import {
  AdapterError,
  assertCanReply,
  assertParentOnPost,
  AuthExpiredError,
  RateLimitError,
  ReplyOutcomeUnknownError,
  SpendCapReachedError,
  SpendLimitError,
  type FollowingList,
  type FollowingQuery,
  type PageQuery,
  type PlatformAdapter,
  type PlatformProfile,
  type PostPage,
  type PostQuery,
  type PostReplyRequest,
  type ProfileCache,
} from '../adapter.js';
import { stableId } from '../ids.js';
import { findLink } from '../links.js';
import { replyCapabilityFor } from '../reply-policy.js';
import { X_COSTS, type SpendBudget } from '../spending.js';
import type {
  ConnectedAccount,
  IsoTimestamp,
  MediaType,
  MetricSnapshot,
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

/** The most users or posts that X returns by id at once. */
const MAX_IDS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

const userSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string(),
  profile_image_url: z.string().optional(),
});
type XUser = z.infer<typeof userSchema>;
/** Who wrote a post. */
type Author = Pick<PlatformProfile, 'handle' | 'displayName'>;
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

const metricsSchema = z.object({
  data: z.array(xPostSchema.pick({ id: true, public_metrics: true })).default([]),
});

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
  'tweet.fields': 'author_id,created_at,public_metrics,referenced_tweets,attachments,note_tweet',
};
const USER_FIELDS = 'username,name,profile_image_url';
/** Goes with the `attachments.media_keys` expansion, which leaves out URLs by default. */
const MEDIA_FIELDS = { 'media.fields': 'url,preview_image_url' };

export interface LiveXAdapterOptions {
  http: HttpClient;
  accessTokenFor: AccessTokenProvider;
  /** Outlives this adapter, so that a restart does not pay for the same profiles again. */
  profiles: ProfileCache;
  /** After how many days a profile is read again to name the author of something new. */
  profileMaxAgeDays?: number | undefined;
  now?: () => Date;
}

/**
 * X API v2. X bills for every item it returns, and for every reply, so everything needs a
 * `budget`. The most that a request can cost is reserved before it is sent.
 *
 * Author profiles cost twice as much as posts. So they are not requested along with the
 * posts, which would pay for the same people every time, but looked up once and remembered.
 */
export class LiveXAdapter implements PlatformAdapter {
  readonly platforms = ['x'] as const satisfies readonly Platform[];

  readonly #options: LiveXAdapterOptions;

  constructor(options: LiveXAdapterOptions) {
    this.#options = options;
  }

  async fetchPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    const params = {
      ...POST_FIELDS,
      ...MEDIA_FIELDS,
      pagination_token: query.cursor ?? undefined,
    };
    if (query.sourceType === 'mention') {
      const { list, authors } = await this.list(
        account,
        `/users/${account.platformAccountId}/mentions`,
        query,
        {
          params: { ...params, since_id: query.sinceId, expansions: 'attachments.media_keys' },
          withAuthors: true,
          minimum: 5,
          cursorParam: 'pagination_token',
        },
      );
      return this.toPage(account, query, list, (post) => authors.get(post.author_id ?? ''));
    }

    const author =
      query.sourceType === 'owned'
        ? { ...account, platformUserId: account.platformAccountId }
        : await this.findUser(account, query);
    if (!author) return { items: [], nextCursor: null, metrics: [] };
    const { list } = await this.list(account, `/users/${author.platformUserId}/tweets`, query, {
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
    return this.toPage(account, query, list, () => author);
  }

  async fetchMetrics(
    account: ConnectedAccount,
    posts: readonly UnifiedPost[],
    { budget }: { budget?: SpendBudget | undefined },
  ): Promise<MetricSnapshot[]> {
    if (posts.length === 0) return [];
    const wanted = Math.min(posts.length, MAX_IDS);
    const granted = await this.reserve(budget, X_COSTS.post, wanted, 1);
    const reserved = granted * X_COSTS.post;
    const ids = posts.slice(0, granted).map((post) => post.platformPostId);
    const response = await this.read(
      account,
      '/tweets',
      { ids: ids.join(','), 'tweet.fields': 'public_metrics' },
      budget,
      reserved,
    );
    const { data } = parseBody('x', metricsSchema, response.body);
    await budget?.release(Math.max(reserved - data.length * X_COSTS.post, 0));
    const capturedAt = this.now().toISOString();
    return data.map((source) => toMetrics(account, source, capturedAt));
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
    const { list, authors } = await this.list(account, '/tweets/search/recent', query, {
      params: { ...POST_FIELDS, query: `conversation_id:${post.platformPostId}` },
      withAuthors: true,
      minimum: 10,
      cursorParam: 'next_token',
    });
    const items = list.data
      .filter((reply) => reply.id !== post.platformPostId)
      .map((reply): UnifiedComment => {
        const author = authors.get(reply.author_id ?? '');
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
          authorHandle: toHandle(author?.handle, reply.author_id),
          authorDisplayName: author?.displayName || 'Unknown',
          isOwn: reply.author_id === account.platformAccountId,
          publishedAt: toIsoTimestamp('x', reply.created_at),
        };
      });
    return { items, nextCursor: list.meta.next_token ?? null };
  }

  async fetchFollowing(account: ConnectedAccount, query: FollowingQuery): Promise<FollowingList> {
    const budget = requireBudget(query.budget);
    const granted = await budget.reserve(X_COSTS.user, query.limit, 1);
    if (granted === null) return { accounts: [], budgetLimited: true };
    const reserved = granted * X_COSTS.user;
    const response = await this.read(
      account,
      `/users/${account.platformAccountId}/following`,
      { max_results: granted, 'user.fields': `${USER_FIELDS},description` },
      budget,
      reserved,
      'Reconnect this X account first. Its login is from before this app could ask for whom you follow.',
    );
    const { data, meta } = parseBody('x', followingSchema, response.body);
    // Fewer than were paid for, and no more pages: that was everyone, not the budget's doing.
    const isEveryone = data.length < granted && meta.next_token === undefined;
    await budget.release(Math.max(reserved - data.length * X_COSTS.user, 0));
    // Paid for, so putting one of them on the watchlist later costs nothing more.
    await this.remember(data);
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
    const cost = findLink(body) === null ? X_COSTS.reply : X_COSTS.replyWithLink;
    await this.reserve(request.budget, cost, 1, 1);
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
    if (response.status >= 300) {
      await request.budget?.release(cost);
      throw this.toError(account, response);
    }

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

  /**
   * Whose posts to read. A known one is never looked up again, however old: the id does not
   * change. If someone else takes over the handle, `ProfileCache.save` makes room for them.
   */
  private async findUser(account: ConnectedAccount, query: PostQuery): Promise<PlatformProfile | null> {
    const handle = query.watchedHandle ?? '';
    if (!/^\w{1,20}$/.test(handle)) return null;
    const known = await this.#options.profiles.findByHandle('x', handle);
    if (known) return known;

    await this.reserve(query.budget, X_COSTS.user, 1, 1);
    const response = await this.read(
      account,
      `/users/by/username/${handle}`,
      { 'user.fields': USER_FIELDS },
      query.budget,
      X_COSTS.user,
    );
    // Renamed and deleted accounts are reported as an error next to the missing data.
    const { data } = parseBody('x', z.object({ data: userSchema.optional() }), response.body);
    if (!data) {
      await query.budget?.release(X_COSTS.user);
      return null;
    }
    const [profile = null] = await this.remember([data]);
    return profile;
  }

  private async remember(users: readonly XUser[]): Promise<PlatformProfile[]> {
    const fetchedAt = this.now().toISOString();
    const profiles = users.map(
      (user): PlatformProfile => ({
        platformUserId: user.id,
        handle: toHandle(user.username),
        displayName: user.name.trim() || user.username,
        avatarUrl: user.profile_image_url ?? null,
        fetchedAt,
      }),
    );
    await this.#options.profiles.save('x', profiles);
    return profiles;
  }

  /**
   * Who wrote these posts, by user id. Only looks up those that are not known, or whose
   * profile is too old. The caller has reserved one profile for each post, and what is not
   * needed of that is given back here.
   */
  private async findAuthors(
    account: ConnectedAccount,
    list: XList,
    budget: SpendBudget | undefined,
  ): Promise<Map<string, Author>> {
    const { profiles, profileMaxAgeDays = 7 } = this.#options;
    const authors = new Map<string, Author>([[account.platformAccountId, account]]);
    const add = (found: readonly PlatformProfile[]) => {
      for (const profile of found) authors.set(profile.platformUserId, profile);
    };
    const missing = () => [
      ...new Set(list.data.flatMap(({ author_id: id }) => (id && !authors.has(id) ? id : []))),
    ];

    const included = list.includes.users;
    add(await this.remember(included));
    const oldest = new Date(this.now().getTime() - profileMaxAgeDays * DAY_MS).toISOString();
    const known = await profiles.findByIds('x', missing());
    add(known.filter(({ fetchedAt }) => fetchedAt >= oldest));

    const ids = missing();
    const unneeded = list.data.length - included.length - ids.length;
    await budget?.release(Math.max(unneeded * X_COSTS.user, 0));
    if (ids.length === 0) return authors;
    const response = await this.read(
      account,
      '/users',
      { ids: ids.join(','), 'user.fields': USER_FIELDS },
      budget,
      ids.length * X_COSTS.user,
    );
    // Deleted and suspended accounts are left out, and not billed.
    const { data } = parseBody('x', z.object({ data: z.array(userSchema).default([]) }), response.body);
    add(await this.remember(data));
    await budget?.release(Math.max(ids.length - data.length, 0) * X_COSTS.user);
    return authors;
  }

  private async list(
    account: ConnectedAccount,
    path: string,
    query: PageQuery,
    options: {
      params: Params;
      /** Whether the posts are by different people, who then have to be found out. */
      withAuthors: boolean;
      /** Smallest page X accepts. */
      minimum: number;
      cursorParam: 'pagination_token' | 'next_token';
    },
  ): Promise<{ list: XList; authors: Map<string, Author> }> {
    // With room for every author, so that posts that were paid for never lack theirs.
    const itemCost = X_COSTS.post + (options.withAuthors ? X_COSTS.user : 0);
    const wanted = Math.min(Math.max(query.limit, options.minimum), 100);
    const size = await this.reserve(query.budget, itemCost, wanted, options.minimum);
    const reserved = size * itemCost;
    const response = await this.read(
      account,
      path,
      {
        ...options.params,
        max_results: size,
        [options.cursorParam]: query.cursor ?? undefined,
      },
      query.budget,
      reserved,
    );
    const list = parseBody('x', listSchema, response.body);
    await query.budget?.release(Math.max(size - list.data.length, 0) * itemCost);
    const authors = options.withAuthors
      ? await this.findAuthors(account, list, query.budget)
      : new Map<string, Author>();
    return { list, authors };
  }

  private async reserve(
    budget: SpendBudget | undefined,
    itemCost: number,
    wanted: number,
    minimum: number,
  ): Promise<number> {
    const granted = await requireBudget(budget).reserve(itemCost, wanted, minimum);
    if (granted === null) throw new SpendCapReachedError('x');
    return granted;
  }

  /** Sends a read whose cost was reserved. Gives that back if X did not bill it. */
  private async read(
    account: ConnectedAccount,
    path: string,
    params: Params,
    budget: SpendBudget | undefined,
    reserved: number,
    /** What to say if the login does not allow this. */
    ifForbidden?: string,
  ): Promise<HttpResponse> {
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
      if (!(error instanceof HttpNetworkError)) await budget?.release(reserved);
      if (error instanceof HttpNetworkError) {
        throw new AdapterError('x', "Couldn't reach X", { cause: error });
      }
      throw error;
    }
    if (response.status >= 300) {
      await budget?.release(reserved);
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
    authorOf: (post: XPost) => Author | undefined,
  ): PostPage {
    const media = new Map(list.includes.media.map((item) => [item.media_key, item]));
    const capturedAt = this.now().toISOString();

    const items = list.data.map((source): UnifiedPost => {
      const author = authorOf(source);
      const handle = toHandle(author?.handle, source.author_id);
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
        authorDisplayName: author?.displayName || 'Unknown',
        publishedAt: toIsoTimestamp('x', source.created_at),
      };
    });
    const metrics = list.data.map((source) => toMetrics(account, source, capturedAt));
    return { items, nextCursor: list.meta.next_token ?? null, metrics };
  }
}

function requireBudget(budget: SpendBudget | undefined): SpendBudget {
  if (!budget) throw new AdapterError('x', 'Using X requires a spending budget');
  return budget;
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

function toMetrics(
  account: ConnectedAccount,
  source: Pick<XPost, 'id' | 'public_metrics'>,
  capturedAt: string,
): MetricSnapshot {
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
