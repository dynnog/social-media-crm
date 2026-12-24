import { expect, it } from 'vitest';
import {
  describeBriefingsLeft,
  describeDraftsLeft,
  describeSpending,
  describeWatchlistLimit,
  toCents,
  usageOverviewSchema,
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
