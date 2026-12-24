export {
  AVAILABLE_PLATFORMS,
  CONTACT_PLATFORMS,
  isFollowUpDue,
  MEDIA_LABELS,
  PLATFORM_LABELS,
  SOURCE_BADGES,
  SOURCE_LABELS,
  stageLabel,
  SUGGESTED_TAGS,
  tagLabel,
} from '@social-crm/core';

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

export const formatDate = (timestamp: string): string =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(timestamp));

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

export const describeInteraction = (lastInteractionAt: string | null): string =>
  lastInteractionAt ? `Last interacted ${formatRelative(lastInteractionAt)}` : 'Never interacted';
