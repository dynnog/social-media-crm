/**
 * What each plan includes. The only place that says so: the API enforces it, and the apps and
 * the MCP server show it.
 */

/** From the smallest to the largest. */
export const TIERS = ['free', 'creator', 'business'] as const;
export type Tier = (typeof TIERS)[number];

export const PAID_PLANS = ['creator', 'business'] as const satisfies readonly Tier[];
export type PaidPlan = (typeof PAID_PLANS)[number];

export const ADD_ONS = ['x_pack', 'extra_whatsapp'] as const;
export type AddOn = (typeof ADD_ONS)[number];
/** How many of each. */
export type AddOnCounts = Record<AddOn, number>;

/** What a user can buy to get past a limit. */
export const UPGRADES = [...PAID_PLANS, 'x_pack'] as const;
export type Upgrade = (typeof UPGRADES)[number];

/** What a plan can limit, for `PlanLimitError`. */
export const PLAN_FEATURES = [
  'connected_accounts',
  'x_accounts',
  'contacts',
  'watched_contacts',
  'briefings',
  'ai_drafts',
  'mcp',
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

/** `unanswered_only`: agents see what needs a reply and nothing else. */
export const MCP_SCOPES = ['unanswered_only', 'full'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export interface Entitlements {
  /** All platforms together, X included. */
  connectedAccounts: number;
  xAccounts: number;
  /** What each X account may spend in a calendar month. */
  xSpendCentsPerAccount: number;
  /** `null` for any number. */
  contacts: number | null;
  /** Contacts whose posts are shown in the feed. */
  watchedContacts: number;
  /** Besides the morning briefing. */
  manualBriefingsPerDay: number;
  morningBriefing: boolean;
  aiDraftsPerMonth: number;
  mcpScope: McpScope;
  mcpCallsPerDay: number;
  /** For the WhatsApp inbox, which does not exist yet. */
  whatsAppNumbers: number;
}

/** What one X account may spend, whichever plan or add-on it comes from. */
const X_SPEND_CENTS = 500;

const PLANS: Record<Tier, Entitlements> = {
  free: {
    connectedAccounts: 2,
    xAccounts: 0,
    xSpendCentsPerAccount: 0,
    contacts: 25,
    watchedContacts: 5,
    manualBriefingsPerDay: 0,
    morningBriefing: false,
    aiDraftsPerMonth: 0,
    mcpScope: 'unanswered_only',
    mcpCallsPerDay: 50,
    whatsAppNumbers: 0,
  },
  creator: {
    connectedAccounts: 5,
    xAccounts: 0,
    xSpendCentsPerAccount: 0,
    contacts: null,
    watchedContacts: 50,
    manualBriefingsPerDay: 1,
    morningBriefing: true,
    aiDraftsPerMonth: 100,
    mcpScope: 'full',
    mcpCallsPerDay: 1_000,
    whatsAppNumbers: 0,
  },
  business: {
    connectedAccounts: 10,
    xAccounts: 1,
    xSpendCentsPerAccount: X_SPEND_CENTS,
    contacts: null,
    watchedContacts: 250,
    manualBriefingsPerDay: 1,
    morningBriefing: true,
    aiDraftsPerMonth: 200,
    mcpScope: 'full',
    mcpCallsPerDay: 5_000,
    whatsAppNumbers: 1,
  },
};

/** In cents for each month, as shown in the apps. What is really charged is set at Stripe. */
export const PRICES: Record<PaidPlan | AddOn, Record<BillingInterval, number>> = {
  creator: { month: 2_400, year: 1_900 },
  business: { month: 5_900, year: 4_900 },
  x_pack: { month: 1_500, year: 1_500 },
  extra_whatsapp: { month: 1_000, year: 1_000 },
};

/** Add-ons extend a paid plan or the trial. On the free plan they do nothing. */
export function entitlementsFor(tier: Tier, addOns: AddOnCounts = NO_ADD_ONS): Entitlements {
  const plan = PLANS[tier];
  if (tier === 'free') return plan;
  const xAccounts = plan.xAccounts + addOns.x_pack;
  return {
    ...plan,
    // An account that is paid for by itself does not take the place of another.
    connectedAccounts: plan.connectedAccounts + addOns.x_pack,
    xAccounts,
    xSpendCentsPerAccount: xAccounts > 0 ? X_SPEND_CENTS : 0,
    whatsAppNumbers:
      plan.whatsAppNumbers > 0 ? plan.whatsAppNumbers + addOns.extra_whatsapp : 0,
  };
}

export const NO_ADD_ONS: AddOnCounts = { x_pack: 0, extra_whatsapp: 0 };

/** The tiers above this one in which `includes` holds, the cheapest first. */
export const tiersWith = (
  tier: Tier,
  includes: (entitlements: Entitlements) => boolean,
): PaidPlan[] =>
  PAID_PLANS.filter(
    (plan) => TIERS.indexOf(plan) > TIERS.indexOf(tier) && includes(PLANS[plan]),
  );

/** Everybody starts with this much of Creator, without giving a card. */
export const TRIAL_DAYS = 14;
const DAY_MS = 86_400_000;

/** Named as in Stripe. */
export const SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'paused',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * `past_due` still counts: Stripe is trying the card again, and ends the subscription itself if
 * that does not help.
 */
const PAID_STATUSES: ReadonlySet<SubscriptionStatus> = new Set(['active', 'trialing', 'past_due']);
export const isPaid = ({ status }: { status: SubscriptionStatus }): boolean =>
  PAID_STATUSES.has(status);

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/** One thing a user pays for regularly: a plan, add-ons, or both. */
export interface Subscription {
  /** The payment provider's name for it. */
  id: string;
  status: SubscriptionStatus;
  /** `null` if it only has add-ons. */
  plan: PaidPlan | null;
  interval: BillingInterval;
  addOns: AddOnCounts;
  currentPeriodEnd: string | null;
  /** When it ends, if the user has cancelled it. */
  cancelsAt: string | null;
}

export interface EffectivePlan {
  tier: Tier;
  /** Why the user has this tier. */
  source: 'subscription' | 'trial' | 'free';
  addOns: AddOnCounts;
  entitlements: Entitlements;
  /** Whole days left, counting one that has begun. 0 once it is over. */
  trialDaysLeft: number;
}

/**
 * The one rule for what a user may do. The best plan they pay for counts, or else the trial.
 * Add-ons of all their subscriptions add up.
 */
export function resolvePlan(user: {
  trialEndsAt: string | null;
  subscriptions: readonly Subscription[];
  now: Date;
}): EffectivePlan {
  const paid = user.subscriptions.filter(isPaid);
  const plan = PAID_PLANS.findLast((name) => paid.some((item) => item.plan === name));
  const trialMs = user.trialEndsAt ? Date.parse(user.trialEndsAt) - user.now.getTime() : 0;
  const trialDaysLeft = Math.max(Math.ceil(trialMs / DAY_MS), 0);
  const tier: Tier = plan ?? (trialDaysLeft > 0 ? 'creator' : 'free');
  const addOns: AddOnCounts = { ...NO_ADD_ONS };
  for (const item of paid) {
    for (const addOn of ADD_ONS) addOns[addOn] += item.addOns[addOn];
  }
  return {
    tier,
    source: plan ? 'subscription' : tier === 'free' ? 'free' : 'trial',
    addOns,
    entitlements: entitlementsFor(tier, addOns),
    trialDaysLeft,
  };
}

export const trialEndFrom = (start: Date): string =>
  new Date(start.getTime() + TRIAL_DAYS * DAY_MS).toISOString();
