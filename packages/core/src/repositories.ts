import type { ProfileCache } from './adapter.js';
import type { AiBriefing } from './ai/briefing.js';
import type { CursorPosition } from './pagination.js';
import type { OAuthProviderName } from './oauth/providers.js';
import type { PipelinePosition, PipelineStage, PipelineTrack } from './pipeline.js';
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
  ThreadComment,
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

export interface FeedFilter {
  userId: string;
  platforms?: readonly Platform[] | undefined;
  connectedAccountIds?: readonly string[] | undefined;
  feedSourceTypes?: readonly FeedSourceType[] | undefined;
  /** Only posts by one of this contact's handles. */
  contactId?: string | undefined;
  /** Only posts published at or after this time. */
  publishedSince?: IsoTimestamp | undefined;
}

export interface FeedQuery extends FeedFilter, PositionQuery {
  /** Only posts with an `unansweredCount` above 0. */
  needsReply?: boolean | undefined;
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
  /** The same post with its counts and contact, as in the feed. */
  findFeedPost(userId: string, postId: string): Promise<FeedPost | null>;
  /** Ordered by `(publishedAt DESC, id DESC)`. */
  listFeed(query: FeedQuery): Promise<FeedPost[]>;
  /** How many of the matching posts need a reply. */
  countNeedingReply(filter: FeedFilter): Promise<number>;
  /** The `unansweredCount` of each post that has any. */
  countUnanswered(postIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Every unanswered comment of the user, or only those on one post: how many, and the
   * newest `limit` with their posts.
   */
  listUnanswered(
    userId: string,
    limit: number,
    postId?: string,
  ): Promise<{ total: number; newest: { comment: ThreadComment; post: UnifiedPost }[] }>;
  /**
   * Marks every comment stored so far as handled. One that is stored later counts as
   * unanswered again, however old it is. `null` if there is no such post.
   */
  markTriaged(userId: string, postId: string): Promise<FeedPost | null>;
  /**
   * Adds or updates posts and returns how many were new. A post found through
   * several sources keeps the closest one: owned, then mention, then watchlist.
   */
  saveMany(posts: readonly UnifiedPost[]): Promise<number>;
  saveMetrics(metrics: readonly MetricSnapshot[]): Promise<void>;
  /** From each post's newest snapshot. Posts without one are left out. */
  latestCommentCounts(postIds: readonly string[]): Promise<Map<string, number | null>>;
  /**
   * The account's own posts whose counts are due to be read again, newest first: published
   * since `publishedSince`, and either last counted before `countedBefore` or with comments
   * that have not been read yet.
   */
  listOutdated(query: {
    accountId: string;
    publishedSince: IsoTimestamp;
    countedBefore: IsoTimestamp;
    limit: number;
  }): Promise<UnifiedPost[]>;
}

export interface CommentRepository {
  find(userId: string, commentId: string): Promise<UnifiedComment | null>;
  /** Ordered by `(publishedAt ASC, id ASC)`. */
  listForPost(
    query: PositionQuery & { userId: string; postId: string },
  ): Promise<ThreadComment[]>;
  /**
   * Adds or updates comments and returns how many were new. A parent that is not
   * stored is dropped, because platforms do not always return the whole thread.
   */
  saveMany(comments: readonly UnifiedComment[]): Promise<number>;
}

/** Follow-up fields are `null` together, except that the note is optional. */
export interface FollowUp {
  nextFollowUpAt: IsoTimestamp | null;
  nextFollowUpNote: string | null;
}

export interface NewContact extends PipelinePosition, FollowUp {
  userId: string;
  displayName: string;
  notes: string;
  tags: string[];
  handles: CrmContactHandle[];
}

/** Fields left out stay as they are. `handles` and `tags` replace the whole list. */
export interface ContactChanges extends Partial<PipelinePosition & FollowUp> {
  displayName?: string | undefined;
  notes?: string | undefined;
  tags?: string[] | undefined;
  handles?: CrmContactHandle[] | undefined;
  lastInteractionAt?: IsoTimestamp | null | undefined;
}

export interface ContactFilter {
  userId: string;
  /** Found in the name, the notes or a handle, ignoring case. */
  search?: string | undefined;
  /** False leaves the notes out of the search. */
  searchNotes?: boolean | undefined;
  tag?: string | undefined;
  /** With at least one of these tags. */
  anyTag?: readonly string[] | undefined;
  /** Only contacts without an interaction since this time. */
  staleSince?: IsoTimestamp | undefined;
  pipelineTrack?: PipelineTrack | undefined;
  pipelineStage?: PipelineStage | undefined;
  /** Only contacts in any pipeline. */
  inPipeline?: boolean | undefined;
  /** Only contacts to follow up with at or before this time. */
  followUpBy?: IsoTimestamp | undefined;
}

export interface ContactQuery extends ContactFilter, PositionQuery {}

export interface PipelineCount {
  track: PipelineTrack;
  stage: PipelineStage;
  count: number;
}

/** Stands in for "never" when sorting by last interaction, so those contacts come first. */
export const NEVER_INTERACTED: IsoTimestamp = '1970-01-01T00:00:00.000Z';

export interface ContactRepository {
  /** Rejects with `HandleTakenError` if another of the user's contacts has one of the handles. */
  create(contact: NewContact): Promise<CrmContact>;
  /**
   * Like `create`, all or nothing. `decide` gets the stored contact, which cannot change
   * until the update is done. If it throws, nothing changes. `null` if there is no such
   * contact.
   */
  update(
    userId: string,
    contactId: string,
    decide: (current: CrmContact) => ContactChanges,
  ): Promise<CrmContact | null>;
  /**
   * Adds the contacts whose handles are all free, in one step, and returns how many. Leaves
   * out the others. No handle may be in the list twice.
   */
  createMissing(contacts: readonly NewContact[]): Promise<number>;
  /**
   * Gives each contact the tags that `decide` returns, all or nothing. If it throws, or a
   * contact does not exist, nothing changes. Returns the id of one that does not exist, or
   * `null`.
   */
  retag(
    userId: string,
    contactIds: readonly string[],
    decide: (contact: Pick<CrmContact, 'id' | 'displayName' | 'tags'>) => string[],
  ): Promise<string | null>;
  /** Also deletes the handles, but no posts or comments. False if there is no such contact. */
  delete(userId: string, contactId: string): Promise<boolean>;
  /**
   * Keeps the later of `at` and what is stored. With `completesFollowUp`, also clears the
   * follow-up in the same step. `null` if there is no such contact.
   */
  recordInteraction(
    userId: string,
    contactId: string,
    at: IsoTimestamp,
    options?: { completesFollowUp?: boolean },
  ): Promise<CrmContact | null>;
  find(userId: string, contactId: string): Promise<CrmContact | null>;
  findByHandle(userId: string, handle: CrmContactHandle): Promise<CrmContact | null>;
  /**
   * Ordered by `(createdAt DESC, id DESC)`. With `followUpBy`, by `(nextFollowUpAt, id)`
   * ascending instead, or else with `staleSince` by `(lastInteractionAt ??
   * NEVER_INTERACTED, id)` ascending.
   */
  list(query: ContactQuery): Promise<CrmContact[]>;
  count(filter: ContactFilter): Promise<number>;
  /** Contacts at each stage, in the order of the tracks and stages. Empty stages are left out. */
  countByStage(userId: string): Promise<PipelineCount[]>;
  /** Every tag in use, in alphabetical order. */
  listTags(userId: string): Promise<string[]>;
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

/**
 * What is limited for each day or month:
 * - `x_spend`: micro-USD spent on X, by account and month
 * - `x_following_import`: imports of whom an X account follows, by account and month
 * - `manual_briefing`: briefings the user asked for, by day
 * - `ai_draft`: drafts written by the AI, by month
 */
export type UsageMeter = 'x_spend' | 'x_following_import' | 'manual_briefing' | 'ai_draft';

export interface UsagePeriod {
  userId: string;
  meter: UsageMeter;
  /** `YYYY-MM-DD` or `YYYY-MM`. */
  period: string;
  /** For meters that count each connected account by itself. */
  accountId?: string | undefined;
}

/** Counts what is limited, so that a limit holds across restarts and simultaneous requests. */
export interface UsageRepository {
  /**
   * Atomically adds up to `wanted` items of `size` each without passing `cap`. Returns how
   * many, or `null` if fewer than `minimum` fit.
   */
  reserve(
    period: UsagePeriod,
    items: { size?: number; wanted: number; minimum: number; cap: number },
  ): Promise<number | null>;
  /** Takes back an amount, which is a number of items times their size. */
  release(period: UsagePeriod, amount: number): Promise<void>;
  get(period: UsagePeriod): Promise<number>;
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

export interface BriefingRepository {
  /** Returns `null`, saving nothing, if that day already has a scheduled briefing. */
  save(briefing: AiBriefing): Promise<AiBriefing | null>;
  hasScheduled(userId: string, briefingDate: string): Promise<boolean>;
  /** Ordered by `(createdAt DESC, id DESC)`. */
  list(query: PositionQuery & { userId: string }): Promise<AiBriefing[]>;
}

export interface Repositories {
  accounts: AccountRepository;
  posts: PostRepository;
  comments: CommentRepository;
  contacts: ContactRepository;
  briefings: BriefingRepository;
  outbox: ReplyOutboxRepository;
  oauthStates: OAuthStateRepository;
  usage: UsageRepository;
  syncStates: SyncStateRepository;
  /** Public profiles, so it is the one repository that is shared by all users. */
  profiles: ProfileCache;
}
