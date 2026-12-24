/** What the apps call things. Shared, so that web and mobile use the same words. */
import { PIPELINE_STAGE_LABELS, PIPELINE_TRACK_LABELS, type PipelinePosition } from './pipeline.js';
import {
  VIP_TAG,
  WATCHLIST_TAG,
  type CrmContact,
  type FeedSourceType,
  type MediaType,
  type Platform,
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
