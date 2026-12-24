/**
 * Core domain types. Everything here is JSON-safe (timestamps are strings, not
 * `Date`) so the same shapes can cross HTTP, MCP and IPC boundaries unchanged.
 */

import type { PipelinePosition } from './pipeline.js';

/**
 * `youtube` and `twitch` are reserved: valid data, but no adapter exists yet. Neither does
 * one for `linkedin`, which so far is only for the handles of contacts.
 */
export const PLATFORMS = [
  'instagram',
  'facebook',
  'threads',
  'x',
  'youtube',
  'twitch',
  'linkedin',
] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<Platform, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  x: 'X',
  youtube: 'YouTube',
  twitch: 'Twitch',
  linkedin: 'LinkedIn',
};

export const META_PLATFORMS = [
  'instagram',
  'facebook',
  'threads',
] as const satisfies readonly Platform[];

/** Where Meta's terms apply to what is done with the data. */
export const isMetaPlatform = (platform: Platform): boolean =>
  (META_PLATFORMS as readonly Platform[]).includes(platform);

export const FEED_SOURCE_TYPES = ['owned', 'mention', 'watchlist'] as const;
export type FeedSourceType = (typeof FEED_SOURCE_TYPES)[number];

export const MEDIA_TYPES = ['text', 'image', 'carousel', 'video', 'short', 'livestream'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const REPLY_CAPABILITIES = ['inline_api', 'deep_link_only'] as const;
export type ReplyCapability = (typeof REPLY_CAPABILITIES)[number];

/** Sync reads the posts of contacts with this tag. */
export const WATCHLIST_TAG = 'watchlist';

/** For people the user does not want to lose touch with. */
export const VIP_TAG = 'vip';

/** Where sync can read the posts of someone else's account. */
export const WATCHLIST_PLATFORMS = [
  'instagram',
  'threads',
  'x',
] as const satisfies readonly Platform[];

export const ACCOUNT_STATUSES = ['active', 'expired', 'revoked'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** UTC ISO-8601 with exactly three fractional digits, so string order is time order. */
export type IsoTimestamp = string;

/** A social account the user connected. Tokens are deliberately not part of this type. */
export interface ConnectedAccount {
  id: string;
  userId: string;
  platform: Platform;
  platformAccountId: string;
  handle: string;
  displayName: string;
  status: AccountStatus;
  tokenExpiresAt: IsoTimestamp | null;
}

export const SYNC_STATUSES = [
  'ok',
  'budget_limited',
  'rate_limited',
  'auth_expired',
  'failed',
] as const;
/** How an account's last sync ended. Anything fetched before a problem was kept. */
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/** How an account fared in one sync. `plan_limited` ones were not read, because of the user's plan. */
export const SYNC_OUTCOMES = [...SYNC_STATUSES, 'plan_limited'] as const;
export type SyncOutcome = (typeof SYNC_OUTCOMES)[number];

/** An account as shown in the app, with how its last sync went. */
export interface AccountOverview extends ConnectedAccount {
  lastSync: { at: IsoTimestamp; status: SyncStatus } | null;
}

export interface AccountSyncResult {
  connectedAccountId: string;
  status: SyncOutcome;
  /** Posts and comments that were not stored before. */
  newPosts: number;
  newComments: number;
  /** What to tell the user, or `null` if nothing went wrong. */
  message: string | null;
}

export interface SyncReport {
  accounts: AccountSyncResult[];
  newPosts: number;
  newComments: number;
  /** True if reading stopped at our own limit or at the platform's spending cap. */
  budgetLimited: boolean;
}

export const ADAPTER_MODES = ['mock', 'live'] as const;
export type AdapterMode = (typeof ADAPTER_MODES)[number];

export const AI_PROVIDER_NAMES = ['mock', 'anthropic'] as const;
export type AiProviderName = (typeof AI_PROVIDER_NAMES)[number];

/** What this installation can do. Never contains credentials. */
export interface Capabilities {
  adapterMode: AdapterMode;
  /** Who writes briefings and drafts. */
  aiProvider: AiProviderName;
  /** Whether there is an API key for a real provider, even if it is not in use. */
  aiConfigured: boolean;
  briefingScheduleEnabled: boolean;
  /** Which logins have app credentials. `meta` covers Instagram and Facebook Pages. */
  oauthEnabled: { meta: boolean; threads: boolean; x: boolean };
}

export interface QuotaStatus {
  limit: number;
  left: number;
}

/** How much of each limit is used up. Months are UTC. */
export interface UsageOverview {
  /** When the monthly limits start over. */
  monthEndsAt: IsoTimestamp;
  x: {
    accounts: {
      connectedAccountId: string;
      /** This month, rounded up. */
      spentCents: number;
      /** Whether whom it follows was imported this month, which can be done once. */
      followingImported: boolean;
    }[];
    /** For each account. */
    capCents: number;
    /** X accounts chosen for the feed. A sync reads only the first `watchedLimit` of them. */
    watched: number;
    watchedLimit: number;
    replyLinksAllowed: boolean;
  };
  /** `null` where nothing is limited, on a personal installation. */
  connectedAccounts: { limit: number | null; used: number };
  contacts: { limit: number | null; used: number };
  /** Contacts chosen for the feed, on every platform. */
  watchedContacts: { limit: number | null; used: number };
  /** For today, on the clock that the morning briefing goes by. */
  manualBriefings: QuotaStatus;
  /** For this month. */
  aiDrafts: QuotaStatus;
}

/** Stands in for authors whose handle the platform withheld, so it identifies nobody. */
export const UNKNOWN_HANDLE = 'unknown';

export interface CrmContactHandle {
  platform: Platform;
  /** Lowercase, without a leading `@`. */
  handle: string;
}

export interface CrmContact extends PipelinePosition {
  id: string;
  userId: string;
  displayName: string;
  notes: string;
  /** Lowercase and without repeats. */
  tags: string[];
  handles: CrmContactHandle[];
  /** When the user last replied to them or logged an interaction. `null` if never. */
  lastInteractionAt: IsoTimestamp | null;
  /** When the user wants to be reminded of them. */
  nextFollowUpAt: IsoTimestamp | null;
  /** What to follow up on. Always `null` without a `nextFollowUpAt`. */
  nextFollowUpNote: string | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Who the author of a post or comment is in the CRM, without the private notes. */
export type ContactSummary = Pick<
  CrmContact,
  'id' | 'displayName' | 'tags' | 'pipelineTrack' | 'pipelineStage'
>;

export interface UnifiedPost {
  id: string;
  /** The account whose feed this post was fetched through, not necessarily its author. */
  connectedAccountId: string;
  platform: Platform;
  platformPostId: string;
  feedSourceType: FeedSourceType;
  replyCapability: ReplyCapability;
  externalUrl: string;
  mediaType: MediaType;
  mediaUrls: string[];
  /** Used by platforms with titled content, such as YouTube and Twitch. */
  title: string | null;
  body: string;
  authorHandle: string;
  authorDisplayName: string;
  publishedAt: IsoTimestamp;
}

/** Latest engagement counts. `null` means the platform did not report the metric. */
export interface PostMetrics {
  likes: number | null;
  shares: number | null;
  views: number | null;
}

/** A post as shown in the feed. */
export interface FeedPost extends UnifiedPost {
  /** Comments stored here, including the user's own replies. */
  commentCount: number;
  metrics: PostMetrics | null;
  /** The contact with the author's handle, if there is one. */
  contact: ContactSummary | null;
  /**
   * Comments that still need a reply. Always 0 for `deep_link_only` posts. Elsewhere it
   * counts the comments by other people, unless:
   * - one of the user's accounts answered it directly,
   * - one of them later replied to the post itself, or in the same thread, or
   * - it was already stored when the user last marked the post as handled.
   */
  unansweredCount: number;
  /** When the user last marked the post's comments as handled. */
  lastTriagedAt: IsoTimestamp | null;
}

/** What changed when choosing whose posts are in the feed. */
export interface FeedSelectionResult {
  added: number;
  removed: number;
  /** How many contacts are chosen now. */
  inFeed: number;
}

/** What became of each row of a `Connections.csv`. */
export interface LinkedInImportResult {
  imported: number;
  /** Already a contact, or repeated in the file. */
  skipped: number;
  /** New, but left out because the user's plan has no room for more contacts. */
  overLimit: number;
  /** Without a usable link to a LinkedIn profile. */
  invalid: number;
  totalRows: number;
}

export interface XFollowingImportResult {
  imported: number;
  /** Already a contact. */
  skipped: number;
  /** New, but left out because the user's plan has no room for more contacts. */
  overLimit: number;
  /** True if the spending limit may have left some out. */
  budgetLimited: boolean;
}

export interface ContactDetail extends CrmContact {
  /** Posts by any of the contact's handles, newest first. */
  recentPosts: FeedPost[];
}

export interface UnifiedComment {
  id: string;
  postId: string;
  parentCommentId: string | null;
  platform: Platform;
  platformCommentId: string;
  body: string;
  authorHandle: string;
  authorDisplayName: string;
  /** True when written by one of the user's connected accounts. */
  isOwn: boolean;
  publishedAt: IsoTimestamp;
}

/** A comment as shown in a post's thread. */
export interface ThreadComment extends UnifiedComment {
  /** The contact with the author's handle, if there is one. */
  contact: ContactSummary | null;
}

/** Point-in-time counts. `null` means the platform did not report the metric. */
export interface MetricSnapshot {
  id: string;
  connectedAccountId: string;
  /** `null` for account-level snapshots. */
  postId: string | null;
  capturedAt: IsoTimestamp;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  followers: number | null;
}

export interface Page<T> {
  items: T[];
  /** Pass back as `cursor` to get the next page. `null` on the last page. */
  nextCursor: string | null;
}

export interface FeedPage extends Page<FeedPost> {
  /** How many posts need a reply among those that match the other filters, on any page. */
  needsReplyCount: number;
}

export interface ContactPage extends Page<CrmContact> {
  /** Every tag the user has given to any contact, in alphabetical order. */
  tags: string[];
}

export interface ReplyOptions {
  capability: ReplyCapability;
  /** The account that replies to this post are sent from. */
  connectedAccountId: string;
  /** The post on its platform. */
  externalUrl: string;
  /** Where to reply by hand: X's reply composer, or the post itself elsewhere. */
  manualReplyUrl: string;
}

export interface CommentThread extends Page<ThreadComment> {
  reply: ReplyOptions;
  /** As in `FeedPost`: counts the whole thread, not only this page. */
  unansweredCount: number;
}
