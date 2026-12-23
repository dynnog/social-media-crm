import { z } from 'zod';
import {
  AdapterError,
  assertCanReply,
  assertParentOnPost,
  assertRepliesFromSameAccount,
  AuthExpiredError,
  RateLimitError,
  ReplyOutcomeUnknownError,
  type PageQuery,
  type PlatformAdapter,
  type PostPage,
  type PostQuery,
  type PostReplyRequest,
} from '../adapter.js';
import { hmacSha256Hex } from '../crypto/encoding.js';
import { PlatformMismatchError } from '../errors.js';
import { stableId } from '../ids.js';
import { replyCapabilityFor } from '../reply-policy.js';
import {
  META_PLATFORMS,
  PLATFORM_LABELS,
  type ConnectedAccount,
  type MediaType,
  type MetricSnapshot,
  type Page,
  type UnifiedComment,
  type UnifiedPost,
} from '../types.js';
import {
  encodeParams,
  FORM_HEADERS,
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

export const GRAPH_API = 'https://graph.facebook.com/v27.0';
export const THREADS_API = 'https://graph.threads.com/v1.0';

const EMPTY = { items: [], nextCursor: null };

const count = z.number().int().nonnegative().optional();
const paging = z
  .object({
    cursors: z.object({ after: z.string().optional() }).optional(),
    next: z.string().optional(),
  })
  .optional();
const listOf = <Item extends z.ZodType>(item: Item) => z.object({ data: z.array(item), paging });
const idSchema = z.object({ id: z.string() });

const igMediaSchema = z.object({
  id: z.string(),
  caption: z.string().optional(),
  media_type: z.string().optional(),
  media_product_type: z.string().optional(),
  media_url: z.string().optional(),
  permalink: z.string(),
  timestamp: z.string(),
  username: z.string().optional(),
  like_count: count,
  comments_count: count,
  view_count: count,
});
type IgMedia = z.infer<typeof igMediaSchema>;

const igDiscoverySchema = z.object({
  business_discovery: z.object({
    username: z.string(),
    name: z.string().optional(),
    media: listOf(igMediaSchema).optional(),
  }),
});

const igReplySchema = z.object({
  id: z.string(),
  text: z.string().optional(),
  timestamp: z.string(),
  username: z.string().optional(),
  from: z.object({ id: z.string(), username: z.string().optional() }).optional(),
});
type IgReply = z.infer<typeof igReplySchema>;
const igCommentSchema = igReplySchema.extend({ replies: listOf(igReplySchema).optional() });

const summary = z.object({ summary: z.object({ total_count: count }).optional() }).optional();
const fbPostSchema = z.object({
  id: z.string(),
  message: z.string().optional(),
  story: z.string().optional(),
  created_time: z.string(),
  permalink_url: z.string(),
  from: z.object({ id: z.string(), name: z.string() }).optional(),
  attachments: z
    .object({
      data: z.array(
        z.object({
          media_type: z.string().optional(),
          media: z.object({ image: z.object({ src: z.string() }).optional() }).optional(),
        }),
      ),
    })
    .optional(),
  shares: z.object({ count }).optional(),
  reactions: summary,
  comments: summary,
});
const fbCommentSchema = z.object({
  id: z.string(),
  message: z.string().optional(),
  created_time: z.string(),
  from: z.object({ id: z.string(), name: z.string() }).optional(),
  parent: idSchema.optional(),
});

const threadsPostSchema = z.object({
  id: z.string(),
  media_type: z.string().optional(),
  media_url: z.string().optional(),
  permalink: z.string(),
  username: z.string().optional(),
  text: z.string().optional(),
  timestamp: z.string(),
});
const threadsReplySchema = z.object({
  id: z.string(),
  text: z.string().optional(),
  username: z.string().optional(),
  timestamp: z.string(),
  replied_to: idSchema.optional(),
  is_reply_owned_by_me: z.boolean().optional(),
});

const errorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    code: z.number().optional(),
    is_transient: z.boolean().optional(),
  }),
});

const IG_FIELDS =
  'id,caption,media_type,media_product_type,media_url,permalink,timestamp,username,like_count,comments_count';
const FB_FIELDS =
  'id,message,story,created_time,permalink_url,from,attachments{media_type,media},shares,reactions.limit(0).summary(true),comments.limit(0).summary(true)';
const THREADS_FIELDS = 'id,media_type,media_url,permalink,username,text,timestamp';

/** 102 and 190: the session or token is no longer valid. */
const AUTH_CODES = new Set([102, 190]);
/** App, user, Page, custom and business-use-case limits. */
const RATE_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002]);
/** Unknown and temporary failures, after which the request may have gone through. */
const TRANSIENT_CODES = new Set([1, 2]);

export interface LiveMetaAdapterOptions {
  http: HttpClient;
  accessTokenFor: AccessTokenProvider;
  /** Signs Facebook and Instagram calls, which an app can be set to require. */
  appSecret?: string | undefined;
  now?: () => Date;
  /** Waits while Threads prepares a reply. */
  sleep?: (ms: number) => Promise<void>;
}

/** The Instagram (with Facebook Login), Facebook Pages and Threads APIs. */
export class LiveMetaAdapter implements PlatformAdapter {
  readonly platforms = META_PLATFORMS;
  readonly #options: LiveMetaAdapterOptions;

  constructor(options: LiveMetaAdapterOptions) {
    this.#options = options;
  }

  async fetchPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    const page = await this.fetchPage(account, query);
    const { since } = query;
    if (!since) return page;
    // Reading is free here, and Business Discovery cannot be asked for a time.
    const items = page.items.filter((post) => post.publishedAt >= since);
    const kept = new Set<string | null>(items.map((post) => post.id));
    return {
      items,
      metrics: page.metrics.filter((metric) => kept.has(metric.postId)),
      // Newest first, so everything after an older post is older too.
      nextCursor: items.length < page.items.length ? null : page.nextCursor,
    };
  }

  private async fetchPage(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    switch (account.platform) {
      case 'instagram':
        return this.fetchInstagramPosts(account, query);
      case 'facebook':
        return this.fetchFacebookPosts(account, query);
      case 'threads':
        return this.fetchThreadsPosts(account, query);
      default:
        throw new PlatformMismatchError(account.platform, this.platforms);
    }
  }

  async fetchComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    if (account.platform !== post.platform) {
      throw new PlatformMismatchError(account.platform, [post.platform]);
    }
    // Only a count is available for watched accounts.
    if (post.feedSourceType === 'watchlist') return EMPTY;
    switch (account.platform) {
      case 'instagram':
        return this.fetchInstagramComments(account, post, query);
      case 'facebook':
        return this.fetchFacebookComments(account, post, query);
      case 'threads':
        return this.fetchThreadsComments(account, post, query);
      default:
        throw new PlatformMismatchError(account.platform, this.platforms);
    }
  }

  async postReply(account: ConnectedAccount, request: PostReplyRequest): Promise<UnifiedComment> {
    const { post, parentComment = null, body } = request;
    assertCanReply(account, post);
    assertRepliesFromSameAccount(account, post);
    assertParentOnPost(parentComment, post);

    const id =
      post.platform === 'threads'
        ? await this.publishThreadsReply(account, post, parentComment, body)
        : await this.publishComment(account, post, parentComment, body);
    return {
      id: stableId('comment', post.id, id),
      postId: post.id,
      parentCommentId: parentComment?.id ?? null,
      platform: post.platform,
      platformCommentId: id,
      body,
      authorHandle: account.handle,
      authorDisplayName: account.displayName,
      isOwn: true,
      publishedAt: this.now().toISOString(),
    };
  }

  // --- Instagram ---

  private async fetchInstagramPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    if (query.sourceType === 'watchlist') return this.fetchDiscovery(account, query);
    const edge = query.sourceType === 'owned' ? 'media' : 'tags';
    const body = await this.get(account, `/${account.platformAccountId}/${edge}`, {
      fields: IG_FIELDS,
      limit: Math.min(query.limit, 50),
      after: query.cursor ?? undefined,
    });
    const list = parseBody('instagram', listOf(igMediaSchema), body);
    return this.toPostPage(account, query, list.paging?.next ? list.paging.cursors?.after : null, [
      ...list.data.map((media) => this.fromInstagram(media, query.sourceType === 'owned' ? account : null)),
    ]);
  }

  private async fetchDiscovery(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    const handle = query.watchedHandle ?? '';
    // The handle and cursor become part of a query expression, so nothing else may be in them.
    if (!/^[\w.]{1,30}$/.test(handle)) return { ...EMPTY, metrics: [] };
    const after =
      query.cursor && /^[\w=-]+$/.test(query.cursor) ? `.after(${query.cursor})` : '';
    const media = `media.limit(${Math.min(query.limit, 50)})${after}{${IG_FIELDS}}`;
    const body = await this.get(account, `/${account.platformAccountId}`, {
      fields: `business_discovery.username(${handle}){username,name,${media}}`,
    });
    const { business_discovery: profile } = parseBody('instagram', igDiscoverySchema, body);
    const items = profile.media?.data ?? [];
    const author = { handle: profile.username, displayName: profile.name || profile.username };
    return this.toPostPage(
      account,
      query,
      // This edge never sends `next`, so an empty page marks the end.
      items.length > 0 ? profile.media?.paging?.cursors?.after : null,
      items.map((item) => this.fromInstagram(item, author)),
    );
  }

  private fromInstagram(
    media: IgMedia,
    author: { handle: string; displayName: string } | null,
  ): SourcePost {
    const type = media.media_product_type === 'REELS' ? 'REELS' : (media.media_type ?? 'IMAGE');
    const types: Record<string, MediaType> = {
      CAROUSEL_ALBUM: 'carousel',
      VIDEO: 'video',
      REELS: 'short',
    };
    return {
      id: media.id,
      url: media.permalink,
      mediaType: types[type] ?? 'image',
      mediaUrls: media.media_url ? [media.media_url] : [],
      body: media.caption ?? '',
      authorHandle: toHandle(author?.handle, media.username),
      authorDisplayName: author?.displayName || media.username || 'Unknown',
      publishedAt: toIsoTimestamp('instagram', media.timestamp),
      likes: media.like_count,
      comments: media.comments_count,
      views: media.view_count,
    };
  }

  private async fetchInstagramComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    // Instagram only shows comments to the account that published the post.
    if (post.feedSourceType !== 'owned') return EMPTY;
    const fields = 'id,text,timestamp,username,from';
    const body = await this.get(account, `/${post.platformPostId}/comments`, {
      fields: `${fields},replies.limit(50){${fields}}`,
      limit: Math.min(query.limit, 50),
      after: query.cursor ?? undefined,
    });
    const list = parseBody('instagram', listOf(igCommentSchema), body);
    const convert = (source: IgReply, parentId: string | null) => {
      const username = source.username ?? source.from?.username;
      return this.toComment(account, post, {
        id: source.id,
        parentId,
        text: source.text,
        handle: toHandle(username, source.from?.id),
        name: username ?? 'Unknown',
        isOwn: source.from?.id === account.platformAccountId || toHandle(username) === account.handle,
        publishedAt: source.timestamp,
      });
    };
    return {
      items: list.data.flatMap((comment) => [
        convert(comment, null),
        ...(comment.replies?.data ?? []).map((reply) => convert(reply, comment.id)),
      ]),
      nextCursor: (list.paging?.next && list.paging.cursors?.after) || null,
    };
  }

  // --- Facebook Pages ---

  private async fetchFacebookPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    // Reading other Pages needs a separately reviewed permission, so there is no watchlist.
    if (query.sourceType === 'watchlist') return { ...EMPTY, metrics: [] };
    const edge = query.sourceType === 'owned' ? 'posts' : 'tagged';
    const body = await this.get(account, `/${account.platformAccountId}/${edge}`, {
      fields: FB_FIELDS,
      limit: Math.min(query.limit, 100),
      after: query.cursor ?? undefined,
    });
    const list = parseBody('facebook', listOf(fbPostSchema), body);
    const types: Record<string, MediaType> = {
      photo: 'image',
      album: 'carousel',
      video: 'video',
      reel: 'short',
    };
    return this.toPostPage(
      account,
      query,
      list.paging?.next ? list.paging.cursors?.after : null,
      list.data.map((post) => {
        const attachment = post.attachments?.data[0];
        const isSelf = query.sourceType === 'owned' || post.from?.id === account.platformAccountId;
        const image = attachment?.media?.image?.src;
        return {
          id: post.id,
          url: post.permalink_url,
          mediaType: types[attachment?.media_type ?? ''] ?? 'text',
          mediaUrls: image ? [image] : [],
          body: post.message ?? post.story ?? '',
          // Facebook does not expose usernames, only ids and names.
          authorHandle: isSelf ? account.handle : toHandle(post.from?.id),
          authorDisplayName: isSelf ? account.displayName : (post.from?.name ?? 'Facebook user'),
          publishedAt: toIsoTimestamp('facebook', post.created_time),
          likes: post.reactions?.summary?.total_count,
          comments: post.comments?.summary?.total_count,
          shares: post.shares?.count,
        };
      }),
    );
  }

  private async fetchFacebookComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    const body = await this.get(account, `/${post.platformPostId}/comments`, {
      // `stream` includes replies to comments.
      filter: 'stream',
      fields: 'id,message,created_time,from,parent{id}',
      limit: Math.min(query.limit, 100),
      after: query.cursor ?? undefined,
    });
    const list = parseBody('facebook', listOf(fbCommentSchema), body);
    return {
      items: list.data.map((comment) => {
        const isOwn = comment.from?.id === account.platformAccountId;
        return this.toComment(account, post, {
          id: comment.id,
          parentId: comment.parent?.id ?? null,
          text: comment.message,
          handle: isOwn ? account.handle : toHandle(comment.from?.id),
          name: comment.from?.name ?? 'Facebook user',
          isOwn,
          publishedAt: comment.created_time,
        });
      }),
      nextCursor: (list.paging?.next && list.paging.cursors?.after) || null,
    };
  }

  /** Instagram and Facebook replies. */
  private async publishComment(
    account: ConnectedAccount,
    post: UnifiedPost,
    parent: UnifiedComment | null,
    message: string,
  ): Promise<string> {
    let path = `/${parent?.platformCommentId ?? post.platformPostId}/comments`;
    let params: Params = { message };
    if (post.platform === 'instagram' && post.feedSourceType === 'mention') {
      path = `/${account.platformAccountId}/mentions`;
      params = { message, media_id: post.platformPostId, comment_id: parent?.platformCommentId };
    } else if (post.platform === 'instagram' && parent) {
      path = `/${parent.platformCommentId}/replies`;
    }
    const created = idSchema.safeParse(await this.publish(account, post, path, params));
    // Accepted without an id: the reply is live but cannot be recorded.
    if (!created.success) throw new ReplyOutcomeUnknownError(post);
    return created.data.id;
  }

  // --- Threads ---

  private async fetchThreadsPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    const common = {
      fields: THREADS_FIELDS,
      limit: Math.min(query.limit, 100),
      after: query.cursor ?? undefined,
    };
    let body: unknown;
    if (query.sourceType === 'watchlist') {
      if (!query.watchedHandle) return { ...EMPTY, metrics: [] };
      body = await this.get(account, '/profile_posts', { ...common, username: query.watchedHandle });
    } else {
      const edge = query.sourceType === 'owned' ? 'threads' : 'mentions';
      body = await this.get(account, `/${account.platformAccountId}/${edge}`, common);
    }
    const list = parseBody('threads', listOf(threadsPostSchema), body);
    const types: Record<string, MediaType> = {
      IMAGE: 'image',
      VIDEO: 'video',
      CAROUSEL_ALBUM: 'carousel',
    };
    return this.toPostPage(
      account,
      query,
      // Threads does not send `next`, so an empty page marks the end.
      list.data.length > 0 ? list.paging?.cursors?.after : null,
      list.data
        // Plain reposts have no content of their own.
        .filter((post) => post.media_type !== 'REPOST_FACADE')
        .map((post) => {
          const isSelf = query.sourceType === 'owned';
          return {
            id: post.id,
            url: post.permalink,
            mediaType: types[post.media_type ?? ''] ?? 'text',
            mediaUrls: post.media_url ? [post.media_url] : [],
            body: post.text ?? '',
            authorHandle: isSelf ? account.handle : toHandle(post.username),
            authorDisplayName: isSelf ? account.displayName : (post.username ?? 'Unknown'),
            publishedAt: toIsoTimestamp('threads', post.timestamp),
          };
        }),
    );
  }

  private async fetchThreadsComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    const body = await this.get(account, `/${post.platformPostId}/conversation`, {
      fields: 'id,text,username,timestamp,replied_to,is_reply_owned_by_me',
      reverse: 'false',
      limit: Math.min(query.limit, 100),
      after: query.cursor ?? undefined,
    });
    const list = parseBody('threads', listOf(threadsReplySchema), body);
    return {
      items: list.data.map((reply) =>
        this.toComment(account, post, {
          id: reply.id,
          parentId: reply.replied_to?.id ?? null,
          text: reply.text,
          handle: toHandle(reply.username),
          name: reply.username ?? 'Unknown',
          isOwn: reply.is_reply_owned_by_me ?? toHandle(reply.username) === account.handle,
          publishedAt: reply.timestamp,
        }),
      ),
      nextCursor: (list.data.length > 0 && list.paging?.cursors?.after) || null,
    };
  }

  /**
   * Threads publishes in two steps: prepare a container, then publish it. Nothing is
   * public until the second step, so a failure before it is a definite failure.
   */
  private async publishThreadsReply(
    account: ConnectedAccount,
    post: UnifiedPost,
    parent: UnifiedComment | null,
    text: string,
  ): Promise<string> {
    const prepared = await this.request(account, 'POST', '/me/threads', {
      media_type: 'TEXT',
      text,
      reply_to_id: parent?.platformCommentId ?? post.platformPostId,
    });
    const container = parseBody('threads', idSchema, prepared).id;
    await this.waitUntilReady(account, container);

    const path = `/${account.platformAccountId}/threads_publish`;
    const attempt = () => this.publish(account, post, path, { creation_id: container });
    let published: unknown;
    try {
      published = await attempt();
    } catch (error) {
      if (!(error instanceof ReplyOutcomeUnknownError)) throw error;
      // Safe to repeat: publishing the same container again returns the existing id.
      try {
        published = await attempt();
      } catch (retryError) {
        // However definite this failure is, the first attempt may still have published.
        throw new ReplyOutcomeUnknownError(post, { cause: retryError });
      }
    }
    const result = idSchema.safeParse(published);
    if (!result.success) throw new ReplyOutcomeUnknownError(post);
    return result.data.id;
  }

  private async waitUntilReady(account: ConnectedAccount, container: string): Promise<void> {
    const sleep =
      this.#options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    const statusSchema = z.object({ status: z.string(), error_message: z.string().optional() });
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const body = await this.get(account, `/${container}`, { fields: 'status,error_message' });
      const { status, error_message: reason } = parseBody('threads', statusSchema, body);
      if (status === 'FINISHED' || status === 'PUBLISHED') return;
      if (status !== 'IN_PROGRESS') {
        throw new AdapterError('threads', `Threads rejected the reply: ${describeUpstream(reason)}`);
      }
      await sleep(3_000);
    }
    throw new AdapterError('threads', 'Threads took too long to prepare the reply. It was not sent.');
  }

  // --- Shared ---

  private now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  private get(account: ConnectedAccount, path: string, params: Params): Promise<unknown> {
    return this.request(account, 'GET', path, params);
  }

  /** A request that makes something public, so an unclear result must be reported as such. */
  private async publish(
    account: ConnectedAccount,
    post: UnifiedPost,
    path: string,
    params: Params,
  ): Promise<unknown> {
    let response: HttpResponse;
    const request = await this.prepare(account, 'POST', path, params);
    try {
      response = await this.#options.http(request);
    } catch (error) {
      throw new ReplyOutcomeUnknownError(post, { cause: error });
    }
    const failure = errorSchema.safeParse(response.body).data?.error;
    const isUnclear =
      response.status >= 500 ||
      failure?.is_transient === true ||
      TRANSIENT_CODES.has(failure?.code ?? -1);
    if (response.status >= 300 && isUnclear) throw new ReplyOutcomeUnknownError(post);
    return this.unwrap(account, response);
  }

  private async request(
    account: ConnectedAccount,
    method: 'GET' | 'POST',
    path: string,
    params: Params,
  ): Promise<unknown> {
    const request = await this.prepare(account, method, path, params);
    let response: HttpResponse;
    try {
      response = await this.#options.http(request);
    } catch (error) {
      if (!(error instanceof HttpNetworkError)) throw error;
      throw new AdapterError(account.platform, `Couldn't reach ${PLATFORM_LABELS[account.platform]}`, {
        cause: error,
      });
    }
    return this.unwrap(account, response);
  }

  private async prepare(
    account: ConnectedAccount,
    method: 'GET' | 'POST',
    path: string,
    params: Params,
  ) {
    const token = await this.#options.accessTokenFor(account);
    const { appSecret } = this.#options;
    const isThreads = account.platform === 'threads';
    const url = `${isThreads ? THREADS_API : GRAPH_API}${path}`;
    const all = {
      ...params,
      access_token: token,
      appsecret_proof:
        appSecret && !isThreads ? await hmacSha256Hex(appSecret, token) : undefined,
    };
    return method === 'GET'
      ? { method, url: withQuery(url, all) }
      : { method, url, headers: FORM_HEADERS, body: encodeParams(all) };
  }

  private unwrap(account: ConnectedAccount, response: HttpResponse): unknown {
    if (response.status < 300) return response.body;
    const { platform } = account;
    const failure = errorSchema.safeParse(response.body).data?.error;
    const code = failure?.code ?? -1;
    if (response.status === 401 || AUTH_CODES.has(code)) {
      return raise(new AuthExpiredError(platform, account.id));
    }
    if (response.status === 429 || RATE_CODES.has(code)) {
      return raise(new RateLimitError(platform, retryAfter(response)));
    }
    return raise(
      new AdapterError(
        platform,
        `${PLATFORM_LABELS[platform]} refused the request (${response.status}): ${describeUpstream(failure?.message)}`,
      ),
    );
  }

  private toPostPage(
    account: ConnectedAccount,
    query: PostQuery,
    nextCursor: string | null | undefined,
    sources: SourcePost[],
  ): PostPage {
    const capturedAt = this.now().toISOString();
    const items = sources.map(
      (source): UnifiedPost => ({
        id: stableId('post', account.id, source.id),
        connectedAccountId: account.id,
        platform: account.platform,
        platformPostId: source.id,
        feedSourceType: query.sourceType,
        replyCapability: replyCapabilityFor(query.sourceType),
        externalUrl: source.url,
        mediaType: source.mediaType,
        mediaUrls: source.mediaUrls,
        title: null,
        body: source.body,
        authorHandle: source.authorHandle,
        authorDisplayName: source.authorDisplayName,
        publishedAt: source.publishedAt,
      }),
    );
    const metrics = sources.map((source): MetricSnapshot => {
      const postId = stableId('post', account.id, source.id);
      return {
        id: stableId('metric', postId, capturedAt),
        connectedAccountId: account.id,
        postId,
        capturedAt,
        likes: source.likes ?? null,
        comments: source.comments ?? null,
        shares: source.shares ?? null,
        views: source.views ?? null,
        followers: null,
      };
    });
    return { items, nextCursor: nextCursor ?? null, metrics };
  }

  private toComment(
    account: ConnectedAccount,
    post: UnifiedPost,
    source: {
      id: string;
      parentId: string | null;
      text: string | undefined;
      handle: string;
      name: string;
      isOwn: boolean;
      publishedAt: string;
    },
  ): UnifiedComment {
    const isNested = source.parentId !== null && source.parentId !== post.platformPostId;
    return {
      id: stableId('comment', post.id, source.id),
      postId: post.id,
      parentCommentId: isNested ? stableId('comment', post.id, source.parentId ?? '') : null,
      platform: account.platform,
      platformCommentId: source.id,
      body: commentText(source.text),
      authorHandle: source.handle,
      authorDisplayName: source.name,
      isOwn: source.isOwn,
      publishedAt: toIsoTimestamp(account.platform, source.publishedAt),
    };
  }
}

/** What the three APIs' posts have in common. */
interface SourcePost {
  id: string;
  url: string;
  mediaType: MediaType;
  mediaUrls: string[];
  body: string;
  authorHandle: string;
  authorDisplayName: string;
  publishedAt: string;
  likes?: number | undefined;
  comments?: number | undefined;
  shares?: number | undefined;
  views?: number | undefined;
}

function raise(error: Error): never {
  throw error;
}

function retryAfter(response: HttpResponse): number | null {
  const seconds = Number(response.header('retry-after') ?? Number.NaN);
  if (Number.isFinite(seconds)) return seconds * 1000;
  // Keyed by business id; each entry says in minutes when calls work again.
  const usageSchema = z.record(
    z.string(),
    z.array(z.object({ estimated_time_to_regain_access: z.number().optional() })),
  );
  try {
    const header = response.header('x-business-use-case-usage');
    const usage = usageSchema.parse(JSON.parse(header ?? ''));
    const minutes = Math.max(
      ...Object.values(usage)
        .flat()
        .map((entry) => entry.estimated_time_to_regain_access ?? 0),
    );
    return minutes > 0 ? minutes * 60_000 : null;
  } catch {
    return null;
  }
}
