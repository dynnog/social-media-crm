/** Phones have no `Intl.RelativeTimeFormat` and only part of `Intl.NumberFormat`. */

export function formatCount(value: number): string {
  for (const [suffix, size] of [['B', 1e9], ['M', 1e6], ['K', 1e3]] as const) {
    if (value >= size) return `${Number((value / size).toFixed(1))}${suffix}`;
  }
  return String(Number(value.toFixed(1)));
}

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
  new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(
    new Date(timestamp),
  );

const UNITS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
] as const;

/** Such as "3 days ago" or "in 1 hour". */
export function formatRelative(timestamp: string): string {
  const seconds = (Date.parse(timestamp) - Date.now()) / 1_000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  if (!unit) return 'just now';
  const count = Math.floor(Math.abs(seconds) / unit[1]);
  const amount = `${count} ${unit[0]}${count === 1 ? '' : 's'}`;
  return seconds < 0 ? `${amount} ago` : `in ${amount}`;
}

export const describeInteraction = (lastInteractionAt: string | null): string =>
  lastInteractionAt ? `Last interacted ${formatRelative(lastInteractionAt)}` : 'Never interacted';

const two = (value: number): string => String(value).padStart(2, '0');

/** The date and time as the user types them, in the time zone of the phone. */
export function toLocalFields(timestamp: string | null): { date: string; time: string } {
  if (!timestamp) return { date: '', time: '' };
  const at = new Date(timestamp);
  return {
    date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}:${two(at.getMinutes())}`,
  };
}

/** `null` if they are not a real date and time, such as February 30. */
export function fromLocalFields(date: string, time: string): string | null {
  const day = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date.trim());
  const clock = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!day || !clock) return null;
  const [year = 0, month = 0, dayOfMonth = 0] = day.slice(1).map(Number);
  const [hours = 0, minutes = 0] = clock.slice(1).map(Number);
  const at = new Date(year, month - 1, dayOfMonth, hours, minutes);
  const isReal =
    year >= 1971 &&
    at.getMonth() === month - 1 &&
    at.getDate() === dayOfMonth &&
    hours < 24 &&
    minutes < 60;
  return isReal ? at.toISOString() : null;
}
