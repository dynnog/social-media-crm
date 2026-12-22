import { DomainError, PlatformMismatchError } from './errors.js';
import { manualReplyUrl, replyCapabilityFor } from './reply-policy.js';
import type {
  ConnectedAccount,
  FeedSourceType,
  MetricSnapshot,
  Page,
  Platform,
  UnifiedComment,
  UnifiedPost,
} from './types.js';

export interface PageQuery {
  limit: number;
  cursor?: string | null | undefined;
}

export interface PostReplyRequest {
  post: UnifiedPost;
  /** Set to answer a specific comment instead of the post itself. */
  parentComment?: UnifiedComment | null;
  body: string;
}

/**
 * The only way the app talks to a social platform. Implementations must use
 * official APIs, return normalized domain types, and fail with an
 * `AdapterError` or another `DomainError`, never a raw HTTP or SDK error.
 */
export interface PlatformAdapter {
  readonly platforms: readonly Platform[];

  /** Newest first. */
  fetchPosts(
    account: ConnectedAccount,
    query: PageQuery & { sourceType: FeedSourceType },
  ): Promise<Page<UnifiedPost>>;

  /** Oldest first, replies included as rows with a `parentCommentId`. */
  fetchComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>>;

  /** Must reject with `ReplyNotSupportedError` before any network call if the post is link-only. */
  postReply(account: ConnectedAccount, request: PostReplyRequest): Promise<UnifiedComment>;

  fetchPostMetrics(account: ConnectedAccount, post: UnifiedPost): Promise<MetricSnapshot>;
}

/** A platform refused or could not serve a request. */
export class AdapterError extends DomainError {
  readonly code: string = 'ADAPTER_FAILED';

  constructor(
    readonly platform: Platform,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class RateLimitError extends AdapterError {
  override readonly code = 'RATE_LIMITED';

  constructor(
    platform: Platform,
    /** `null` when the platform did not say how long to wait. */
    readonly retryAfterMs: number | null,
    options?: ErrorOptions,
  ) {
    super(platform, `${platform} rate limit reached`, options);
  }
}

export class AuthExpiredError extends AdapterError {
  override readonly code = 'AUTH_EXPIRED';

  constructor(
    platform: Platform,
    readonly connectedAccountId: string,
    options?: ErrorOptions,
  ) {
    super(platform, `The ${platform} account must be reconnected`, options);
  }
}

export class ReplyNotSupportedError extends AdapterError {
  override readonly code = 'REPLY_NOT_SUPPORTED';

  /** The post on its platform. */
  readonly externalUrl: string;
  /** Where the user can reply by hand. */
  readonly manualReplyUrl: string;

  constructor(post: UnifiedPost) {
    super(
      post.platform,
      `${post.platform} does not allow replying to this post by API. Open ${post.externalUrl}`,
    );
    this.externalUrl = post.externalUrl;
    this.manualReplyUrl = manualReplyUrl(post);
  }
}

/** Reply rules that hold on every platform. Adapters may add stricter ones. */
export function assertCanReply(account: ConnectedAccount, post: UnifiedPost): void {
  if (account.platform !== post.platform) {
    throw new PlatformMismatchError(account.platform, [post.platform]);
  }
  // The source is checked too, so a mislabelled watchlist post is still refused.
  if (
    post.replyCapability === 'deep_link_only' ||
    replyCapabilityFor(post.feedSourceType) === 'deep_link_only'
  ) {
    throw new ReplyNotSupportedError(post);
  }
}

export interface AdapterRegistry {
  get(platform: Platform): PlatformAdapter;
}

export function createAdapterRegistry(adapters: readonly PlatformAdapter[]): AdapterRegistry {
  const byPlatform = new Map<Platform, PlatformAdapter>();
  for (const adapter of adapters) {
    for (const platform of adapter.platforms) {
      if (byPlatform.has(platform)) throw new Error(`Two adapters registered for ${platform}`);
      byPlatform.set(platform, adapter);
    }
  }
  return {
    get(platform) {
      const adapter = byPlatform.get(platform);
      if (!adapter) throw new AdapterError(platform, `${platform} is not supported yet`);
      return adapter;
    },
  };
}
