import { QuotaExceededError } from '@social-crm/core';

/** Counts one read by an agent. Throws `QuotaExceededError` once the day's calls are used up. */
export type CallLimiter = () => void;

/**
 * Counts in memory, because this app must not be able to write to the database, not even its
 * own numbers. So a restart starts over. One limiter has to serve every connection.
 */
export function createCallLimiter(options: {
  maxPerDay: number;
  now?: (() => Date) | undefined;
}): CallLimiter {
  const { maxPerDay, now = () => new Date() } = options;
  let today = '';
  let calls = 0;
  return () => {
    const day = now().toISOString().slice(0, 10);
    if (day !== today) {
      today = day;
      calls = 0;
    }
    if (calls >= maxPerDay) {
      throw new QuotaExceededError(
        `Rate limit: all ${maxPerDay} calls for today are used up. Try again after 00:00 UTC.`,
      );
    }
    calls += 1;
  };
}
