import type { CursorPosition } from './pagination.js';
import type { OAuthProviderName } from './oauth/providers.js';
import type {
  AccountOverview,
  AccountStatus,
  ConnectedAccount,
  CrmContact,
  CrmContactHandle,
  FeedPost,
  FeedSourceType,
  IsoTimestamp,
  MetricSnapshot,
  Platform,
  SyncStatus,
  UnifiedComment,
  UnifiedPost,
} from './types.js';

/**
 * Storage ports. Services depend on these; `packages/db` implements them.
 *
 * Every lookup takes the `userId` and must return nothing for another user's
 * data. List methods return at most `limit` rows after the `after` position.
 */

export interface PositionQuery {
  limit: number;
  after: CursorPosition | null;
}

export interface FeedQuery extends PositionQuery {
  userId: string;
  platforms?: readonly Platform[] | undefined;
  connectedAccountIds?: readonly string[] | undefined;
  feedSourceTypes?: readonly FeedSourceType[] | undefined;
}

/** Ciphertext from a `TokenVault`. Plaintext tokens never reach storage. */
export interface StoredCredentials {
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: IsoTimestamp | null;
}

export interface AccountRepository {
  /** Ordered by platform, then handle. */
  list(userId: string): Promise<AccountOverview[]>;
  find(userId: string, accountId: string): Promise<ConnectedAccount | null>;
  findCredentials(accountId: string): Promise<StoredCredentials | null>;
  saveCredentials(accountId: string, credentials: StoredCredentials): Promise<void>;
  setStatus(accountId: string, status: AccountStatus): Promise<void>;
  /**
   * Adds an account, or renews one the user already connected and makes it active.
   * Rejects with `ConflictError` if another user has connected it.
   */
  connect(
    account: Omit<ConnectedAccount, 'status' | 'tokenExpiresAt'>,
    credentials: StoredCredentials,
  ): Promise<void>;
}

export interface PostRepository {
  find(userId: string, postId: string): Promise<UnifiedPost | null>;
  /** Ordered by `(publishedAt DESC, id DESC)`. */
  listFeed(query: FeedQuery): Promise<FeedPost[]>;
  /**
   * Adds or updates posts and returns how many were new. A post found through
   * several sources keeps the closest one: owned, then mention, then watchlist.
   */
  saveMany(posts: readonly UnifiedPost[]): Promise<number>;
  saveMetrics(metrics: readonly MetricSnapshot[]): Promise<void>;
  /** From each post's newest snapshot. Posts without one are left out. */
  latestCommentCounts(postIds: readonly string[]): Promise<Map<string, number | null>>;
}

export interface CommentRepository {
  find(userId: string, commentId: string): Promise<UnifiedComment | null>;
  /** Ordered by `(publishedAt ASC, id ASC)`. */
  listForPost(
    query: PositionQuery & { userId: string; postId: string },
  ): Promise<UnifiedComment[]>;
  /**
   * Adds or updates comments and returns how many were new. A parent that is not
   * stored is dropped, because platforms do not always return the whole thread.
   */
  saveMany(comments: readonly UnifiedComment[]): Promise<number>;
}

export interface NewContact {
  userId: string;
  displayName: string;
  notes: string;
  tags: string[];
  handles: CrmContactHandle[];
}

export interface ContactRepository {
  /** Rejects with `ConflictError` if the user already has a contact with one of the handles. */
  create(contact: NewContact): Promise<CrmContact>;
  find(userId: string, contactId: string): Promise<CrmContact | null>;
  findByHandle(userId: string, handle: CrmContactHandle): Promise<CrmContact | null>;
  /** Ordered by `(createdAt DESC, id DESC)`. */
  list(query: PositionQuery & { userId: string }): Promise<CrmContact[]>;
  /** Handles of the contacts tagged `watchlist`, in alphabetical order. */
  listWatchedHandles(userId: string, platform: Platform): Promise<string[]>;
}

/** What the user asked for. Retries of one reply must repeat it exactly. */
export interface ReplyRequest {
  connectedAccountId: string;
  postId: string;
  parentCommentId: string | null;
  body: string;
}

/**
 * - `pending`: handed to the platform, result not known yet. Never sent again.
 * - `sent_upstream`: published, but not stored as a comment yet.
 * - `completed`: published and stored.
 * - `failed`: definitely not published, so it may be tried again.
 */
export const REPLY_STATUSES = ['pending', 'sent_upstream', 'completed', 'failed'] as const;
export type ReplyStatus = (typeof REPLY_STATUSES)[number];

export interface ReplyAttempt extends ReplyRequest {
  id: string;
  status: ReplyStatus;
  /** The published reply, once known. */
  reply: UnifiedComment | null;
}

export interface ReplyOutboxRepository {
  find(userId: string, idempotencyKey: string): Promise<ReplyAttempt | null>;
  /**
   * Atomically records a new attempt, or reopens a failed one, as `pending`. Returns
   * its id, or `null` if another attempt with this key is already past that point.
   */
  claim(userId: string, idempotencyKey: string, request: ReplyRequest): Promise<string | null>;
  markSent(id: string, reply: UnifiedComment): Promise<void>;
  markCompleted(id: string): Promise<void>;
  markFailed(id: string, errorCode: string): Promise<void>;
}

export interface PendingLogin {
  /** A hash, so reading the table does not reveal a usable `state`. */
  stateHash: string;
  userId: string;
  provider: OAuthProviderName;
  encryptedCodeVerifier: string;
  expiresAt: IsoTimestamp;
}

export interface OAuthStateRepository {
  /** Also deletes logins that expired before `now`. */
  save(login: PendingLogin, now: IsoTimestamp): Promise<void>;
  /** Returns and deletes the login, so that each one works once. */
  take(stateHash: string): Promise<PendingLogin | null>;
}

export interface UsageDay {
  userId: string;
  platform: Platform;
  /** UTC, as `YYYY-MM-DD`. */
  day: string;
}

/** Counts billable reads, so a daily cap holds across restarts. */
export interface UsageRepository {
  /**
   * Atomically adds up to `wanted` reads without passing `cap`. Returns how many, or
   * `null` if fewer than `minimum` are left.
   */
  reserve(day: UsageDay, wanted: number, minimum: number, cap: number): Promise<number | null>;
  release(day: UsageDay, reads: number): Promise<void>;
  get(day: UsageDay): Promise<number>;
}

export interface SyncState {
  /** Newest `platformPostId` already read, by source. */
  newestPostIds: Record<string, string>;
}

export interface SyncStateRepository {
  find(accountId: string): Promise<SyncState | null>;
  save(
    accountId: string,
    state: SyncState & { at: IsoTimestamp; status: SyncStatus; errorCode: string | null },
  ): Promise<void>;
}

export interface Repositories {
  accounts: AccountRepository;
  posts: PostRepository;
  comments: CommentRepository;
  contacts: ContactRepository;
  outbox: ReplyOutboxRepository;
  oauthStates: OAuthStateRepository;
  usage: UsageRepository;
  syncStates: SyncStateRepository;
}
