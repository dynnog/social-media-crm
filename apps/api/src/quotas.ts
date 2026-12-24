import { MICROS_PER_USD } from '@social-crm/core';
import type { XSpendLimits } from './services/x-budget.js';

/** What one user may use up. Each limit is explained where it is set, in `.env.example`. */
export interface Quotas {
  xSpend: XSpendLimits;
  /** How many watched X accounts a sync reads. */
  xWatchlistAccounts: number;
  xReplyLinks: boolean;
  /** Besides the morning briefing, by the calendar of the briefings. */
  manualBriefingsPerDay: number;
  /** One for each platform that is asked for. */
  aiDraftsPerMonth: number;
}

export const DEFAULT_QUOTAS: Quotas = {
  xSpend: { perMonth: 5 * MICROS_PER_USD, perSync: MICROS_PER_USD },
  xWatchlistAccounts: 25,
  xReplyLinks: false,
  manualBriefingsPerDay: 1,
  aiDraftsPerMonth: 100,
};
