import {
  getUsageInputSchema,
  toCents,
  type AccountRepository,
  type ContactRepository,
  type GetUsageInput,
  type UsageOverview,
  type UsageRepository,
} from '@social-crm/core';
import type { Quotas } from '../quotas.js';
import { parseInput } from './parse-input.js';
import { localClock, monthOf, startOfNextMonth } from './periods.js';
import { followingImportOf, xSpendOf } from './x-budget.js';

export interface UsageService {
  /** How much of each limit is used up, so that apps can say so before it is reached. */
  getUsage(input: GetUsageInput): Promise<UsageOverview>;
}

export function createUsageService(deps: {
  accounts: AccountRepository;
  contacts: ContactRepository;
  usage: UsageRepository;
  quotas: Quotas;
  /** Whose day counts for briefings. */
  timeZone: string | undefined;
  now: () => Date;
}): UsageService {
  const { accounts, contacts, usage, quotas, now } = deps;
  return {
    async getUsage(input) {
      const { userId } = parseInput(getUsageInputSchema, input);
      const at = now();
      const xAccounts = (await accounts.list(userId)).filter(({ platform }) => platform === 'x');
      const [spending, watched, briefings, drafts] = await Promise.all([
        Promise.all(
          xAccounts.map(async (account) => ({
            connectedAccountId: account.id,
            spentCents: toCents(await usage.get(xSpendOf(account, at))),
            followingImported: (await usage.get(followingImportOf(account, at))) > 0,
          })),
        ),
        contacts.listWatchedHandles(userId, 'x'),
        usage.get({
          userId,
          meter: 'manual_briefing',
          period: localClock(at, deps.timeZone).date,
        }),
        usage.get({ userId, meter: 'ai_draft', period: monthOf(at) }),
      ]);
      return {
        monthEndsAt: startOfNextMonth(at).toISOString(),
        x: {
          accounts: spending,
          capCents: toCents(quotas.xSpend.perMonth),
          watched: watched.length,
          watchedLimit: quotas.xWatchlistAccounts,
          replyLinksAllowed: quotas.xReplyLinks,
        },
        manualBriefings: {
          limit: quotas.manualBriefingsPerDay,
          left: Math.max(quotas.manualBriefingsPerDay - briefings, 0),
        },
        aiDrafts: {
          limit: quotas.aiDraftsPerMonth,
          left: Math.max(quotas.aiDraftsPerMonth - drafts, 0),
        },
      };
    },
  };
}
