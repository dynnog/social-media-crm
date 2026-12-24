import {
  getUsageInputSchema,
  toCents,
  WATCHLIST_TAG,
  type AccountRepository,
  type ContactRepository,
  type GetUsageInput,
  type UsageOverview,
  type UsageRepository,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';
import { localClock, monthOf, startOfNextMonth } from './periods.js';
import type { PlanService } from './plan.service.js';
import { followingImportOf, xSpendOf } from './x-budget.js';

export interface UsageService {
  /** How much of each limit is used up, so that apps can say so before it is reached. */
  getUsage(input: GetUsageInput): Promise<UsageOverview>;
}

export function createUsageService(deps: {
  accounts: AccountRepository;
  contacts: ContactRepository;
  usage: UsageRepository;
  plans: PlanService;
  /** Whose day counts for briefings. */
  timeZone: string | undefined;
  now: () => Date;
}): UsageService {
  const { accounts, contacts, usage, plans, now } = deps;
  return {
    async getUsage(input) {
      const { userId } = parseInput(getUsageInputSchema, input);
      const at = now();
      const [quotas, all] = await Promise.all([plans.limitsOf(userId), accounts.list(userId)]);
      const xAccounts = all.filter(({ platform }) => platform === 'x');
      const [spending, watched, allContacts, watchedContacts, briefings, drafts] = await Promise.all([
        Promise.all(
          xAccounts.map(async (account) => ({
            connectedAccountId: account.id,
            spentCents: toCents(await usage.get(xSpendOf(account, at))),
            followingImported: (await usage.get(followingImportOf(account, at))) > 0,
          })),
        ),
        contacts.listWatchedHandles(userId, 'x'),
        contacts.count({ userId }),
        contacts.count({ userId, tag: WATCHLIST_TAG }),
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
        connectedAccounts: { limit: quotas.connectedAccounts, used: all.length },
        contacts: { limit: quotas.contacts, used: allContacts },
        watchedContacts: { limit: quotas.watchedContacts, used: watchedContacts },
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
