import {
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  VIP_TAG,
  WATCHLIST_TAG,
  type CrmContact,
  type FeedSourceType,
  type MediaType,
  type PipelinePosition,
  type Platform,
} from '@social-crm/core';

export { PLATFORM_LABELS } from '@social-crm/core';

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

const compactNumber = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

export const formatCount = (value: number): string => compactNumber.format(value);

export function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  const isThisYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(isThisYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/** Offered on every contact, whether or not they are in use yet. */
export const SUGGESTED_TAGS = [WATCHLIST_TAG, VIP_TAG];

const TAG_LABELS: Record<string, string> = { [WATCHLIST_TAG]: 'Watchlist', [VIP_TAG]: 'VIP' };

export const tagLabel = (tag: string): string => TAG_LABELS[tag] ?? tag;

/** Such as "Brand Deal: Pitched". `null` for a contact in no pipeline. */
export const stageLabel = ({ pipelineTrack, pipelineStage }: PipelinePosition): string | null =>
  pipelineTrack && pipelineStage
    ? `${PIPELINE_TRACK_LABELS[pipelineTrack]}: ${PIPELINE_STAGE_LABELS[pipelineStage]}`
    : null;

const UNITS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
] as const;
const relativeTime = new Intl.RelativeTimeFormat('en');

export function formatRelative(timestamp: string): string {
  const seconds = (Date.parse(timestamp) - Date.now()) / 1_000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return unit ? relativeTime.format(Math.trunc(seconds / unit[1]), unit[0]) : 'just now';
}

type FollowUp = Pick<CrmContact, 'nextFollowUpAt'>;

export const isFollowUpDue = ({ nextFollowUpAt }: FollowUp): boolean =>
  nextFollowUpAt !== null && Date.parse(nextFollowUpAt) <= Date.now();

export const describeInteraction = (lastInteractionAt: string | null): string =>
  lastInteractionAt ? `Last interacted ${formatRelative(lastInteractionAt)}` : 'Never interacted';
