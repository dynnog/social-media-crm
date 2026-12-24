import { describe, expect, it } from 'vitest';
import {
  entitlementsFor,
  resolvePlan,
  SUBSCRIPTION_STATUSES,
  tiersWith,
  TIERS,
  TRIAL_DAYS,
  trialEndFrom,
  type AddOnCounts,
  type Subscription,
  type SubscriptionStatus,
} from '../src/index.js';

const START = new Date('2026-06-01T12:00:00.000Z');
const TRIAL_END = trialEndFrom(START);
const later = (ms: number) => new Date(START.getTime() + ms);
const DAY = 86_400_000;
const add = (x_pack = 0, extra_whatsapp = 0): AddOnCounts => ({ x_pack, extra_whatsapp });
const buy = (change: Partial<Subscription> = {}): Subscription => ({
  id: 'sub',
  status: 'active',
  plan: 'creator',
  interval: 'month',
  addOns: add(),
  currentPeriodEnd: null,
  cancelsAt: null,
  ...change,
});
const resolve = (subscriptions: Subscription[] = [], now = START, trialEndsAt: string | null = TRIAL_END) =>
  resolvePlan({ trialEndsAt, subscriptions, now });

describe('the trial', () => {
  it('is all of Creator, but without X, for fourteen days to the moment', () => {
    expect(TRIAL_END).toBe('2026-06-15T12:00:00.000Z');
    expect(resolve()).toEqual({
      tier: 'creator',
      source: 'trial',
      addOns: add(),
      entitlements: entitlementsFor('creator'),
      trialDaysLeft: TRIAL_DAYS,
    });
    expect(resolve().entitlements).toMatchObject({ xAccounts: 0, xSpendCentsPerAccount: 0 });
    expect(resolve([], later(13 * DAY + 1))).toMatchObject({ source: 'trial', trialDaysLeft: 1 });
    expect(resolve([], later(14 * DAY - 1))).toMatchObject({ source: 'trial', trialDaysLeft: 1 });
    expect(resolve([], later(14 * DAY))).toMatchObject({ tier: 'free', source: 'free', trialDaysLeft: 0 });
  });

  // Not for sale without a plan. This is what is left of a plan that was cancelled during the trial.
  it('takes over an X Pack that is still paid for, until it ends itself', () => {
    const pack = buy({ plan: null, addOns: add(1) });
    expect(resolve([pack])).toMatchObject({ source: 'trial', entitlements: { xAccounts: 1, xSpendCentsPerAccount: 500 } });
    expect(resolve([pack], later(20 * DAY)).entitlements).toEqual(entitlementsFor('free'));
  });

  it('is not there for somebody who never had one', () => {
    expect(resolve([], START, null)).toMatchObject({ tier: 'free', trialDaysLeft: 0 });
  });
});

describe('subscriptions', () => {
  it.each<[SubscriptionStatus, string]>([
    ['active', 'business'],
    ['trialing', 'business'],
    ['past_due', 'business'],
    ['unpaid', 'free'],
    ['canceled', 'free'],
    ['incomplete', 'free'],
    ['incomplete_expired', 'free'],
    ['paused', 'free'],
  ])('that are %s mean %s', (status, tier) => {
    expect(resolve([buy({ plan: 'business', status })], later(20 * DAY)).tier).toBe(tier);
  });

  it('have a rule for every status', () => expect(SUBSCRIPTION_STATUSES).toHaveLength(8));

  it('count more than the trial, and the best one counts', () => {
    expect(resolve([buy()])).toMatchObject({ tier: 'creator', source: 'subscription', trialDaysLeft: 14 });
    const both = [buy(), buy({ id: 'sub_2', plan: 'business' })];
    for (const list of [both, both.toReversed()]) expect(resolve(list).tier).toBe('business');
  });

  it('add up their add-ons, but only those that are paid for', () => {
    const plan = resolve([
      buy({ plan: 'business', addOns: add(1, 1) }),
      buy({ id: 'sub_2', plan: null, addOns: add(1) }),
      buy({ id: 'sub_3', plan: null, addOns: add(5), status: 'unpaid' }),
    ]);
    expect(plan.addOns).toEqual(add(2, 1));
    expect(plan.entitlements).toMatchObject({ xAccounts: 3, connectedAccounts: 12, whatsAppNumbers: 2 });
  });
});

describe('what the plans include', () => {
  it('grows with each tier, in everything', () => {
    const sizes = TIERS.map((tier) => {
      const { morningBriefing, mcpScope, contacts, ...numbers } = entitlementsFor(tier);
      return { ...numbers, contacts: contacts ?? Infinity, morning: Number(morningBriefing), mcp: Number(mcpScope === 'full') };
    });
    for (const [smaller, larger] of [[sizes[0], sizes[1]], [sizes[1], sizes[2]]] as const) {
      if (!smaller || !larger) throw new Error('A tier is missing');
      for (const key of Object.keys(smaller) as (keyof typeof smaller)[]) {
        expect(larger[key], key).toBeGreaterThanOrEqual(smaller[key]);
      }
    }
  });

  it('matches what is sold', () => {
    expect(entitlementsFor('free')).toMatchObject({
      connectedAccounts: 2,
      xAccounts: 0,
      contacts: 25,
      watchedContacts: 5,
      manualBriefingsPerDay: 0,
      aiDraftsPerMonth: 0,
      mcpScope: 'unanswered_only',
    });
    expect(entitlementsFor('creator')).toMatchObject({
      connectedAccounts: 5,
      xAccounts: 0,
      contacts: null,
      watchedContacts: 50,
      aiDraftsPerMonth: 100,
      mcpScope: 'full',
      whatsAppNumbers: 0,
    });
    expect(entitlementsFor('business')).toMatchObject({
      connectedAccounts: 10,
      xAccounts: 1,
      xSpendCentsPerAccount: 500,
      contacts: null,
      watchedContacts: 250,
      aiDraftsPerMonth: 200,
      whatsAppNumbers: 1,
    });
  });

  it('is extended by add-ons, except on Free', () => {
    expect(entitlementsFor('free', add(3, 3))).toEqual(entitlementsFor('free'));
    expect(entitlementsFor('creator', add(2, 2))).toMatchObject({
      connectedAccounts: 7,
      xAccounts: 2,
      // For each account, so two packs do not let one of them spend twice as much.
      xSpendCentsPerAccount: 500,
      whatsAppNumbers: 0,
    });
  });

  it('says which larger plans would help', () => {
    expect(tiersWith('free', ({ mcpScope }) => mcpScope === 'full')).toEqual(['creator', 'business']);
    expect(tiersWith('creator', ({ xAccounts }) => xAccounts > 0)).toEqual(['business']);
    expect(tiersWith('business', () => true)).toEqual([]);
  });
});
