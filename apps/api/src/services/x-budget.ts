import type { ConnectedAccount, SpendBudget, UsagePeriod, UsageRepository } from '@social-crm/core';
import { monthOf } from './periods.js';

/** In micro-USD, for each X account by itself. */
export interface XSpendLimits {
  perMonth: number;
  /** Keeps one sync from using up the whole month. */
  perSync: number;
}

type AccountRef = Pick<ConnectedAccount, 'id' | 'userId'>;

const monthlyMeter =
  (meter: UsagePeriod['meter']) =>
  (account: AccountRef, at: Date): UsagePeriod => ({
    userId: account.userId,
    meter,
    accountId: account.id,
    period: monthOf(at),
  });
export const xSpendOf = monthlyMeter('x_spend');
export const followingImportOf = monthlyMeter('x_following_import');

/**
 * What one sync, import or reply may spend on X. Every reservation counts towards both
 * limits, and the one for the month holds across restarts and simultaneous requests. All of
 * it belongs to the month in which it began, so that what is given back goes where it came from.
 */
export function createXBudget(deps: {
  usage: UsageRepository;
  account: AccountRef;
  limits: XSpendLimits;
  now: () => Date;
}): SpendBudget {
  const { usage, limits } = deps;
  const month = xSpendOf(deps.account, deps.now());
  let spent = 0;
  return {
    async reserve(itemCost, wanted, minimum) {
      const allowed = Math.min(wanted, Math.floor((limits.perSync - spent) / itemCost));
      const items = { size: itemCost, wanted: allowed, minimum, cap: limits.perMonth };
      const granted = await usage.reserve(month, items);
      spent += (granted ?? 0) * itemCost;
      return granted;
    },
    async release(micros) {
      if (micros <= 0) return;
      spent -= micros;
      await usage.release(month, micros);
    },
  };
}
