import type { ReadBudget, UsageRepository } from '@social-crm/core';

export interface ReadLimits {
  perSync: number;
  perDay: number;
}

/**
 * For one sync or one import. X bills per item read, so each reservation counts towards
 * both limits, and the one for the day holds across restarts.
 */
export function createXBudget(deps: {
  usage: UsageRepository;
  limits: ReadLimits;
  now: () => Date;
  userId: string;
}): ReadBudget {
  const { usage, limits, now, userId } = deps;
  const today = () => ({
    userId,
    platform: 'x' as const,
    day: now().toISOString().slice(0, 10),
  });
  let used = 0;
  return {
    async reserve(wanted, minimum) {
      const allowed = Math.min(wanted, limits.perSync - used);
      if (allowed < minimum) return null;
      const granted = await usage.reserve(today(), allowed, minimum, limits.perDay);
      used += granted ?? 0;
      return granted;
    },
    async release(unused) {
      used -= unused;
      await usage.release(today(), unused);
    },
  };
}
