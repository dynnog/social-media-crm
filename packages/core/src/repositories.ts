import type { ProfileCache } from './adapter.js';
import type { AiBriefing } from './ai/briefing.js';
import type { Subscription } from './entitlements.js';
import type { McpToken } from './mcp-access.js';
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

/** `null` for no limit. */
export interface AccountLimits {
  /** All platforms together, X included. */
  connectedAccounts: number | null;
  xAccounts: number | null;
}

export interface AccountRepository {
  /** Ordered by platform, then handle. */
  list(userId: string): Promise<AccountOverview[]>;
  find(userId: string, accountId: string): Promise<ConnectedAccount | null>;
  /** In the order in which they were connected. */
  listOldestFirst(userId: string): Promise<Pick<ConnectedAccount, 'id' | 'platform'>[]>;
  findCredentials(userId: string, accountId: string): Promise<StoredCredentials | null>;
  saveCredentials(
    userId: string,
    accountId: string,
    credentials: StoredCredentials,
  ): Promise<void>;
  setStatus(userId: string, accountId: string, status: AccountStatus): Promise<void>;
  /**
   * Adds an account, or renews one the user already connected and makes it active.
   * Rejects with `ConflictError` if another user has connected it. Returns false, changing
   * nothing, if it would be new and the user already has as many as `limits` allow. That
   * also holds for simultaneous logins.
   */
  connect(
    account: Omit<ConnectedAccount, 'status' | 'tokenExpiresAt'>,
    credentials: StoredCredentials,
    limits?: AccountLimits,
  ): Promise<boolean>;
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
  countUnanswered(userId: string, postIds: readonly string[]): Promise<Map<string, number>>;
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
   * several sources keeps the closest one: owned, then mention, then watchlist. Rejects,
   * saving nothing, if any of them belongs to an account of somebody else.
   */
  saveMany(userId: string, posts: readonly UnifiedPost[]): Promise<number>;
  /** Rejects like `saveMany`. */
  saveMetrics(userId: string, metrics: readonly MetricSnapshot[]): Promise<void>;
  /** From each post's newest snapshot. Posts without one are left out. */
  latestCommentCounts(
    userId: string,
    postIds: readonly string[],
  ): Promise<Map<string, number | null>>;
  /**
   * The account's own posts whose counts are due to be read again, newest first: published
   * since `publishedSince`, and either last counted before `countedBefore` or with comments
   * that have not been read yet.
   */
  listOutdated(query: {
    userId: string;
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
   * stored is dropped, because platforms do not always return the whole thread. Rejects,
   * saving nothing, if any of them is on a post of somebody else.
   */
  saveMany(userId: string, comments: readonly UnifiedComment[]): Promise<number>;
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
  /** Only looks at handles on these platforms. */
  searchHandlesOn?: readonly Platform[] | undefined;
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

/**
 * How many contacts there may be of some kind. A write that adds one beyond that is undone and
 * rejects with what `exceeded` returns. More than `max` from before is fine, and so is taking some
 * away. `null` for no limit.
 */
export type ContactLimit = { max: number; exceeded: () => Error } | null;
export interface ContactLimits {
  /** For all contacts of the user. */
  total?: ContactLimit;
  /** For those with the `watchlist` tag. */
  watched?: ContactLimit;
}

/** Those that take limits keep to them also when several run at once. */
export interface ContactRepository {
  /** Rejects with `HandleTakenError` if another of the user's contacts has one of the handles. */
  create(contact: NewContact, limits?: ContactLimits): Promise<CrmContact>;
  /**
   * Like `create`, all or nothing. `decide` gets the stored contact, which cannot change
   * until the update is done. If it throws, nothing changes. `null` if there is no such
   * contact.
   */
  update(
    userId: string,
    contactId: string,
    decide: (current: CrmContact) => ContactChanges,
    watchLimit?: ContactLimit,
  ): Promise<CrmContact | null>;
  /**
   * Adds the contacts whose handles are all free, in one step, and leaves out the others. No
   * handle may be in the list twice. If the total limit has room for only some, it adds the first
   * ones and says in `overLimit` how many it left out. It rejects only if there is no room at all.
   */
  createMissing(
    userId: string,
    contacts: readonly Omit<NewContact, 'userId'>[],
    limits?: ContactLimits,
  ): Promise<{ added: number; overLimit: number }>;
  /**
   * Gives each contact the tags that `decide` returns, all or nothing. If it throws, or a
   * contact does not exist, nothing changes. Returns the id of one that does not exist, or
   * `null`.
   */
  retag(
    userId: string,
    contactIds: readonly string[],
    decide: (contact: Pick<CrmContact, 'id' | 'displayName' | 'tags'>) => string[],
    watchLimit?: ContactLimit,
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
  /**
   * Handles of the contacts tagged `watchlist`, in alphabetical order. With `maxContacts`, only
   * of the first so many contacts, on any platform, by when they were added.
   */
  listWatchedHandles(
    userId: string,
    platform: Platform,
    maxContacts?: number | null,
  ): Promise<string[]>;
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
  markSent(userId: string, id: string, reply: UnifiedComment): Promise<void>;
  markCompleted(userId: string, id: string): Promise<void>;
  markFailed(userId: string, id: string, errorCode: string): Promise<void>;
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
  find(userId: string, accountId: string): Promise<SyncState | null>;
  /** Rejects if the account belongs to somebody else. */
  save(
    userId: string,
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

export interface AppUser {
  id: string;
  /** Of the Ura account, from Supabase. `null` for the one user of a personal installation. */
  authUserId: string | null;
  trialEndsAt: IsoTimestamp | null;
  /** What the payment provider calls them. `null` until they buy something. */
  customerId: string | null;
  /** Until when it is taken back. */
  mcpMetaConsent: { grantedAt: IsoTimestamp; version: string } | null;
}

export interface UserRepository {
  find(userId: string): Promise<AppUser | null>;
  /**
   * The user with this Ura account. The first time, adds them with that trial. Later calls, and
   * simultaneous ones, return the same user and never change the trial.
   */
  provision(authUserId: string, trialEndsAt: IsoTimestamp): Promise<AppUser>;
  setMcpMetaConsent(userId: string, consent: AppUser['mcpMetaConsent']): Promise<void>;
}

export interface BillingRepository {
  /** Newest first. */
  listSubscriptions(userId: string): Promise<Subscription[]>;
  hasEvent(eventId: string): Promise<boolean>;
  /**
   * Notes that an event was handled, and what it said about a subscription, all or nothing.
   * Returns false, changing nothing, if it was handled before, even at this very moment.
   *
   * `observedAt` is when the payment provider was asked about the subscription. An older answer
   * never replaces a newer one, in whatever order they arrive.
   */
  handleEvent(
    event: { id: string; type: string },
    update: {
      userId: string;
      customerId: string;
      subscription: Subscription;
      observedAt: IsoTimestamp;
    } | null,
  ): Promise<boolean>;
}

export interface McpTokenRepository {
  /** Returns `null` if the user already has `max` that work, also with simultaneous calls. */
  create(
    token: { userId: string; label: string; prefix: string; tokenHash: string },
    max: number,
  ): Promise<McpToken | null>;
  /** Newest first, with those that were revoked. */
  list(userId: string): Promise<McpToken[]>;
  /** False if the user has no such token. Doing it again changes nothing. */
  revoke(userId: string, tokenId: string): Promise<boolean>;
  /** Whose token this is, if it still works. */
  findOwner(tokenHash: string): Promise<string | null>;
}

export interface Repositories {
  users: UserRepository;
  billing: BillingRepository;
  mcpTokens: McpTokenRepository;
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
