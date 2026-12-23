import type { FeedSourceType, MediaType, Platform } from '@social-crm/core';

export { PLATFORM_LABELS } from '@social-crm/core';

/** Platforms with an adapter. */
export const AVAILABLE_PLATFORMS = [
  'instagram',
  'facebook',
  'threads',
  'x',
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
