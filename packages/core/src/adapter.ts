import {
  DomainError,
  NotFoundError,
  PlatformMismatchError,
  ValidationError,
} from './errors.js';
import { manualReplyUrl, replyCapabilityFor } from './reply-policy.js';
import {
  PLATFORM_LABELS,
  type ConnectedAccount,
  type FeedSourceType,
  type IsoTimestamp,
  type MetricSnapshot,
  type Page,
  type Platform,
  type UnifiedComment,
  type UnifiedPost,
} from './types.js';

/** Limits how many billable items may be read from a platform. */
export interface ReadBudget {
  /** Reserves up to `wanted` reads, or `null` if fewer than `minimum` are left. */
  reserve(wanted: number, minimum: number): Promise<number | null>;
  /** Gives back reads that were reserved but not used. */
  release(unused: number): Promise<void>;
}

export interface PageQuery {
  limit: number;
  /** Opaque: only the adapter that returned it can read it. */
  cursor?: string | null | undefined;
  /** Required by adapters whose platform bills for reads. */
  budget?: ReadBudget | undefined;
}

export interface PostQuery extends PageQuery {
  sourceType: FeedSourceType;
  /** For `watchlist`: whose posts to read. */
  watchedHandle?: string | undefined;
  /** `platformPostId` of the newest post already stored. Adapters may use it to read less. */
  sinceId?: string | undefined;
  /** Leaves out posts from before this time. */
  since?: IsoTimestamp | undefined;
}

/** An account that the user follows. */
export interface FollowedAccount {
  handle: string;
  displayName: string;
  /** What they say about themselves. Empty if nothing. */
  bio: string;
}

export interface FollowingQuery {
  limit: number;
  /** Required by adapters whose platform bills for reads. */
  budget?: ReadBudget | undefined;
}

export interface FollowingList {
  accounts: FollowedAccount[];
  /** True if the budget may have left some out, not if the account follows fewer than `limit`. */
  budgetLimited: boolean;
}

export interface PostPage extends Page<UnifiedPost> {
  /** Engagement reported along with the posts. */
  metrics: MetricSnapshot[];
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
  fetchPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage>;

  /**
   * Replies are included as rows with a `parentCommentId`. Order is up to the
   * platform; storage sorts them.
   */
  fetchComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>>;

  /**
   * Must reject with `ReplyNotSupportedError` before any network call if the post is
   * link-only, and with `ReplyOutcomeUnknownError` if the reply may have been
   * published. Any other `DomainError` promises that it was not.
   */
  postReply(account: ConnectedAccount, request: PostReplyRequest): Promise<UnifiedComment>;

  /** Whom the account follows, on platforms that tell. In the order of the platform. */
  fetchFollowing?(account: ConnectedAccount, query: FollowingQuery): Promise<FollowingList>;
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
    super(platform, `${PLATFORM_LABELS[platform]} is limiting requests. Try again later.`, options);
  }
}

export class AuthExpiredError extends AdapterError {
  override readonly code = 'AUTH_EXPIRED';

  constructor(
    platform: Platform,
    readonly connectedAccountId: string,
    options?: ErrorOptions,
  ) {
    super(platform, `The ${PLATFORM_LABELS[platform]} account needs to be reconnected.`, options);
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
      `${PLATFORM_LABELS[post.platform]} does not allow replying to this post by API. Open ${post.externalUrl}`,
    );
    this.externalUrl = post.externalUrl;
    this.manualReplyUrl = manualReplyUrl(post);
  }
}

/**
 * The reply was sent, but it is not known whether the platform published it. It
 * must not be sent again automatically, because that could post it twice.
 */
export class ReplyOutcomeUnknownError extends AdapterError {
  override readonly code = 'REPLY_OUTCOME_UNKNOWN';
  /** Where the user can check. */
  readonly externalUrl: string;

  constructor(post: UnifiedPost, options?: ErrorOptions) {
    super(
      post.platform,
      `It is not known whether ${PLATFORM_LABELS[post.platform]} published this reply. Check the post before sending it again.`,
      options,
    );
    this.externalUrl = post.externalUrl;
  }
}

/** Our own cap on billable reads would be exceeded. Nothing was requested. */
export class ReadBudgetExceededError extends AdapterError {
  override readonly code = 'READ_BUDGET_EXCEEDED';

  constructor(platform: Platform) {
    super(platform, `The read limit you set for ${PLATFORM_LABELS[platform]} was reached. What was read so far is saved.`);
  }
}

/** The platform refused because its own credits or spending cap ran out. */
export class SpendLimitError extends AdapterError {
  override readonly code = 'SPEND_LIMIT_REACHED';

  constructor(platform: Platform) {
    super(platform, `Your ${PLATFORM_LABELS[platform]} API credits ran out, or its spending cap was reached.`);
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

/**
 * Meta grants comment access through the account that owns or was mentioned in the
 * post, so no other connected account can send the reply.
 */
export function assertRepliesFromSameAccount(account: ConnectedAccount, post: UnifiedPost): void {
  if (account.id !== post.connectedAccountId) {
    throw new ValidationError(
      `${PLATFORM_LABELS[post.platform]} replies must come from the account the post was fetched through`,
    );
  }
}

export function assertParentOnPost(parent: UnifiedComment | null, post: UnifiedPost): void {
  if (parent && parent.postId !== post.id) throw new NotFoundError('comment', parent.id);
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
      if (!adapter) throw new AdapterError(platform, `${PLATFORM_LABELS[platform]} is not supported yet`);
      return adapter;
    },
  };
}
