import {
  MICROS_PER_CENT,
  PlanLimitError,
  resolvePlan,
  tiersWith,
  type AccountLimits,
  type AccountRepository,
  type AppUser,
  type BillingRepository,
  type ConnectedAccount,
  type ContactLimit,
  type EffectivePlan,
  type McpScope,
  type Tier,
  type UserRepository,
} from '@social-crm/core';
import type { Quotas } from '../quotas.js';

/** What one user may do right now. `null` stands for no limit. */
export interface UserLimits extends Quotas, AccountLimits {
  /** `null` on a personal installation, which has no plans. */
  plan: EffectivePlan | null;
  contacts: number | null;
  watchedContacts: number | null;
  morningBriefing: boolean;
  mcpScope: McpScope;
  mcpCallsPerDay: number | null;
}

/** Decides what each user may do. Every other service asks this one, and none looks at plans itself. */
export interface PlanService {
  planOf(user: AppUser): Promise<EffectivePlan>;
  limitsOf(userId: string): Promise<UserLimits>;
  /**
   * The accounts that the plan covers, those connected first. After a change to a smaller plan
   * there can be others: what they brought in stays, but they are not used any more.
   */
  usableAccounts(userId: string, limits: UserLimits): Promise<ReadonlySet<string>>;
  /** Throws `PlanLimitError` unless the account is one of those. */
  assertUsable(account: ConnectedAccount, limits: UserLimits): Promise<void>;
}

export const TIER_NAMES: Record<Tier, string> = {
  free: 'Free',
  creator: 'Creator',
  business: 'Business',
};

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Only for limits that come from a plan. */
export const planOrThrow = ({ plan }: UserLimits): EffectivePlan => {
  if (!plan) throw new Error('A personal installation has no plans');
  return plan;
};

export function accountLimitError(limits: UserLimits, platform: string): PlanLimitError {
  const { tier, source, entitlements } = planOrThrow(limits);
  // An add-on alone is only for those who already pay for a plan.
  if (platform === 'x' && source !== 'subscription' && entitlements.xAccounts === 0) {
    return new PlanLimitError(
      `${source === 'trial' ? 'The trial' : 'The Free plan'} does not include X, because X charges for everything that is read. It needs Creator with the X Pack, or Business.`,
      'x_accounts',
      tier,
      tiersWith(tier, ({ xAccounts }) => xAccounts > 0),
    );
  }
  if (platform === 'x') {
    const { xAccounts } = entitlements;
    return new PlanLimitError(
      xAccounts === 0
        ? 'X is not part of your plan, because X charges for everything that is read. Add the X Pack to use it.'
        : `Your plan includes ${plural(xAccounts, 'X account')}. Each X Pack adds one.`,
      'x_accounts',
      tier,
      ['x_pack', ...tiersWith(tier, (plan) => plan.xAccounts > xAccounts)],
    );
  }
  const { connectedAccounts } = entitlements;
  return new PlanLimitError(
    `The ${TIER_NAMES[tier]} plan includes ${plural(connectedAccounts, 'connected account')}.`,
    'connected_accounts',
    tier,
    tiersWith(tier, (plan) => plan.connectedAccounts > connectedAccounts),
  );
}

// For the repository, which knows how many contacts there are only once it writes.

export function contactLimitOf(limits: UserLimits): ContactLimit {
  const max = limits.contacts;
  if (max === null) return null;
  const { tier } = planOrThrow(limits);
  return {
    max,
    exceeded: () =>
      new PlanLimitError(
        `The ${TIER_NAMES[tier]} plan has room for ${plural(max, 'contact')}. Everyone you have stays. To add somebody new, get a larger plan or delete some.`,
        'contacts',
        tier,
        tiersWith(tier, (plan) => plan.contacts === null || plan.contacts > max),
      ),
  };
}

export function watchLimitOf(limits: UserLimits): ContactLimit {
  const max = limits.watchedContacts;
  if (max === null) return null;
  const { tier } = planOrThrow(limits);
  return {
    max,
    exceeded: () =>
      new PlanLimitError(
        `The ${TIER_NAMES[tier]} plan shows the posts of up to ${plural(max, 'contact')} in your feed. Take somebody out first.`,
        'watched_contacts',
        tier,
        tiersWith(tier, (plan) => plan.watchedContacts > max),
      ),
  };
}

export function createPlanService(deps: {
  /** False on a personal installation. */
  hasPlans: boolean;
  users: UserRepository;
  billing: BillingRepository;
  accounts: AccountRepository;
  /** With plans, only those that no plan sets. Without them, all there is. */
  quotas: Quotas;
  now: () => Date;
}): PlanService {
  const { users, billing, accounts, quotas, now } = deps;

  const planOf: PlanService['planOf'] = async (user) =>
    resolvePlan({
      trialEndsAt: user.trialEndsAt,
      subscriptions: await billing.listSubscriptions(user.id),
      now: now(),
    });

  const usableAccounts: PlanService['usableAccounts'] = async (userId, limits) => {
    const usable = new Set<string>();
    let onX = 0;
    for (const { id, platform } of await accounts.listOldestFirst(userId)) {
      const isFull = limits.connectedAccounts !== null && usable.size >= limits.connectedAccounts;
      const isFullOnX = platform === 'x' && limits.xAccounts !== null && onX >= limits.xAccounts;
      if (isFull || isFullOnX) continue;
      if (platform === 'x') onX += 1;
      usable.add(id);
    }
    return usable;
  };

  return {
    planOf,
    usableAccounts,

    async limitsOf(userId) {
      if (!deps.hasPlans) {
        return {
          ...quotas,
          plan: null,
          connectedAccounts: null,
          xAccounts: null,
          contacts: null,
          watchedContacts: null,
          morningBriefing: true,
          mcpScope: 'full',
          mcpCallsPerDay: null,
        };
      }
      const user = await users.find(userId);
      if (!user) throw new Error('There is no such user');
      const plan = await planOf(user);
      const { entitlements } = plan;
      const perMonth = Math.min(
        quotas.xSpend.perMonth,
        entitlements.xSpendCentsPerAccount * MICROS_PER_CENT,
      );
      return {
        ...quotas,
        xSpend: { perMonth, perSync: quotas.xSpend.perSync },
        manualBriefingsPerDay: entitlements.manualBriefingsPerDay,
        aiDraftsPerMonth: entitlements.aiDraftsPerMonth,
        plan,
        connectedAccounts: entitlements.connectedAccounts,
        xAccounts: entitlements.xAccounts,
        contacts: entitlements.contacts,
        watchedContacts: entitlements.watchedContacts,
        morningBriefing: entitlements.morningBriefing,
        mcpScope: entitlements.mcpScope,
        mcpCallsPerDay: entitlements.mcpCallsPerDay,
      };
    },

    async assertUsable(account, limits) {
      if (!limits.plan) return;
      const usable = await usableAccounts(account.userId, limits);
      if (!usable.has(account.id)) throw accountLimitError(limits, account.platform);
    },
  };
}
