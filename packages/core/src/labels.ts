/** What the apps call things. Shared, so that web and mobile use the same words. */
import { PIPELINE_STAGE_LABELS, PIPELINE_TRACK_LABELS, type PipelinePosition } from './pipeline.js';
import {
  VIP_TAG,
  WATCHLIST_TAG,
  type CrmContact,
  type FeedSourceType,
  type MediaType,
  type Platform,
  type QuotaStatus,
  type UsageOverview,
} from './types.js';

/** Platforms with an adapter. */
export const AVAILABLE_PLATFORMS = [
  'instagram',
  'facebook',
  'threads',
  'x',
] as const satisfies readonly Platform[];

/** Where a contact can have a handle. */
export const CONTACT_PLATFORMS = [
  ...AVAILABLE_PLATFORMS,
  'linkedin',
] as const satisfies readonly Platform[];

export const SOURCE_LABELS: Record<FeedSourceType, string> = {
  owned: 'My posts',
  mention: 'Mentions',
  watchlist: 'Watchlist',
};

export const SOURCE_BADGES: Record<FeedSourceType, string> = {
  owned: 'My post',
  mention: 'Mention',
  watchlist: 'Watchlist',
};

export const MEDIA_LABELS: Record<MediaType, string> = {
  text: 'Text',
  image: 'Image',
  carousel: 'Carousel',
  video: 'Video',
  short: 'Short video',
  livestream: 'Livestream',
};

/** Offered on every contact, whether or not they are in use yet. */
export const SUGGESTED_TAGS = [WATCHLIST_TAG, VIP_TAG];

const TAG_LABELS: Record<string, string> = { [WATCHLIST_TAG]: 'Watchlist', [VIP_TAG]: 'VIP' };

export const tagLabel = (tag: string): string => TAG_LABELS[tag] ?? tag;

/** Such as "Brand Deal: Pitched". `null` for a contact in no pipeline. */
export const stageLabel = ({ pipelineTrack, pipelineStage }: PipelinePosition): string | null =>
  pipelineTrack && pipelineStage
    ? `${PIPELINE_TRACK_LABELS[pipelineTrack]}: ${PIPELINE_STAGE_LABELS[pipelineStage]}`
    : null;

export const isFollowUpDue = ({ nextFollowUpAt }: Pick<CrmContact, 'nextFollowUpAt'>): boolean =>
  nextFollowUpAt !== null && Date.parse(nextFollowUpAt) <= Date.now();

const dollars = (cents: number): string => `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** Such as "$0.35 of $5.00 spent this month". `null` for accounts that cost nothing. */
export function describeSpending({ x }: UsageOverview, connectedAccountId: string): string | null {
  const account = x.accounts.find((other) => other.connectedAccountId === connectedAccountId);
  return account
    ? `${dollars(account.spentCents)} of ${dollars(x.capCents)} spent this month`
    : null;
}

/** `null` unless more X accounts are watched than a sync reads. */
export const describeWatchlistLimit = ({ x }: UsageOverview): string | null =>
  x.watched > x.watchedLimit
    ? `You chose ${x.watched} X accounts, but a sync only reads the first ${x.watchedLimit} by handle, because X charges for each.`
    : null;

export const describeBriefingsLeft = ({ limit, left }: QuotaStatus): string | null =>
  left > 0 ? null : `You have used today's ${limit === 1 ? 'new briefing' : `${limit} new briefings`}. You can write another one tomorrow.`;

export const describeDraftsLeft = ({ limit, left }: QuotaStatus): string =>
  `${left} of ${limit} AI drafts left this month.`;
