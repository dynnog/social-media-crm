import { QuotaExceededError } from '@social-crm/core';

/**
 * Counts one read by an agent of this user. Throws `QuotaExceededError` once the day's calls are
 * used up: as many as their plan has, or without one the limit of this server.
 */
export type CallLimiter = (userId: string, maxInPlan: number | null) => void;

/**
 * Counts in memory, because this app must not be able to write to the database, not even its
 * own numbers. So a restart starts over. One limiter has to serve every connection.
 */
export function createCallLimiter(options: {
  /** For everybody without a plan. */
  maxPerDay: number;
  now?: (() => Date) | undefined;
}): CallLimiter {
  const { maxPerDay, now = () => new Date() } = options;
  let today = '';
  const calls = new Map<string, number>();
  return (userId, maxInPlan) => {
    const day = now().toISOString().slice(0, 10);
    if (day !== today) {
      today = day;
      calls.clear();
    }
    const max = maxInPlan ?? maxPerDay;
    const used = calls.get(userId) ?? 0;
    if (used >= max) {
      throw new QuotaExceededError(
        `Rate limit: all ${max} calls for today are used up. Try again after 00:00 UTC.`,
      );
    }
    calls.set(userId, used + 1);
  };
}
