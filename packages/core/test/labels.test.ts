import { describe, expect, it } from 'vitest';
import {
  describeBriefingsLeft,
  describeDraftsLeft,
  describeEntitlements,
  describePlan,
  describePrice,
  describeSpending,
  describeWatchlistLimit,
  entitlementsFor,
  resolvePlan,
  toCents,
  usageOverviewSchema,
  type BillingStatus,
  type Subscription,
  type UsageOverview,
} from '../src/index.js';

const ACCOUNT = '00000000-0000-4000-8000-000000000001';
const usage: UsageOverview = {
  monthEndsAt: '2027-01-01T00:00:00.000Z',
  x: {
    accounts: [{ connectedAccountId: ACCOUNT, spentCents: 205, followingImported: false }],
    capCents: 500,
    watched: 25,
    watchedLimit: 25,
    replyLinksAllowed: false,
  },
  connectedAccounts: { limit: null, used: 1 },
  contacts: { limit: 25, used: 25 },
  watchedContacts: { limit: null, used: 30 },
  manualBriefings: { limit: 1, left: 1 },
  aiDrafts: { limit: 100, left: 97 },
};

it('puts what is left into words', () => {
  expect(usageOverviewSchema.parse(usage)).toEqual(usage);
  expect(describeSpending(usage, ACCOUNT)).toBe('$2.05 of $5.00 spent this month');
  expect(describeSpending(usage, 'an Instagram account')).toBeNull();
  expect(describeWatchlistLimit(usage)).toBeNull();
  expect(describeWatchlistLimit({ ...usage, x: { ...usage.x, watched: 26 } })).toMatch(/26 .* 25 /);
  expect(describeBriefingsLeft(usage.manualBriefings)).toBeNull();
  expect(describeBriefingsLeft({ limit: 1, left: 0 })).toContain("today's new briefing.");
  expect(describeBriefingsLeft({ limit: 3, left: 0 })).toContain("today's 3 new briefings.");
  expect(describeDraftsLeft(usage.aiDrafts)).toBe('97 of 100 AI drafts left this month.');
});

it('rounds money up, so that it never looks like less', () => {
  expect([0, 1, 5_000, 10_000, 10_001].map(toCents)).toEqual([0, 1, 1, 1, 2]);
});

describe('plans in words', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  const status = (trialDays: number, subscriptions: Subscription[] = []): BillingStatus => ({
    plan: resolvePlan({
      trialEndsAt: new Date(now.getTime() + trialDays * 86_400_000).toISOString(),
      subscriptions,
      now,
    }),
    trialEndsAt: null,
    subscriptions,
    provider: 'stripe',
    portalAvailable: false,
  });

  it('says which plan somebody has, and for how long', () => {
    expect(describePlan(status(9))).toBe('Creator trial, 9 days left');
    expect(describePlan(status(1))).toBe('Creator trial, 1 day left');
    expect(describePlan(status(0))).toBe('Free plan');
    const yearly: Subscription = {
      id: 's',
      status: 'active',
      plan: 'business',
      interval: 'year',
      addOns: { x_pack: 0, extra_whatsapp: 0 },
      currentPeriodEnd: null,
      cancelsAt: null,
    };
    expect(describePlan(status(9, [yearly]))).toBe('Business plan, paid by the year');
    expect(describePlan({ ...status(0), plan: null })).toMatch(/Personal/);
  });

  it('says what is included, and what is not', () => {
    expect(describeEntitlements(entitlementsFor('free'))).toEqual([
      '2 connected accounts',
      'X is not included',
      'Up to 25 contacts',
      'Posts of up to 5 contacts in your feed',
      'No new AI briefings',
      'No AI drafts',
      'AI agents can only read unanswered comments',
    ]);
    expect(describeEntitlements(entitlementsFor('business'))).toContain(
      '1 X account, with up to $5.00 of X usage a month each',
    );
    expect(describeEntitlements(entitlementsFor('creator'))).toContain('Unlimited contacts');
    expect(describePrice('creator', 'month')).toBe('$24 a month');
    expect(describePrice('business', 'year')).toBe('$49 a month, paid yearly');
  });
});

it('does not speak of using up what a plan does not have', () => {
  expect(describeBriefingsLeft({ limit: 0, left: 0 })).toBe('New briefings are not included here.');
  expect(describeDraftsLeft({ limit: 0, left: 0 })).toBe('AI drafts are not included here.');
});
