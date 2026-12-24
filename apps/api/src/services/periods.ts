/** Calendar months are UTC, like X's own billing. `YYYY-MM`. */
export const monthOf = (at: Date): string => at.toISOString().slice(0, 7);

export const startOfNextMonth = (at: Date): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));

/** When a monthly limit starts over, for a message to the user. */
export const nextMonthDate = (at: Date): string => startOfNextMonth(at).toISOString().slice(0, 10);

/** The day and hour on the user's clock. `undefined` is the time zone of this machine. */
export function localClock(at: Date, timeZone: string | undefined): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
  }).formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return { date: `${read('year')}-${read('month')}-${read('day')}`, hour: Number(read('hour')) };
}
