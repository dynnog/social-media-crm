import type { UsageRepository } from '@social-crm/core';
import { expect, it, vi } from 'vitest';
import { createXBudget } from '../src/services/x-budget.js';

function setUp({ left = 1_000_000, perSync = 100_000 } = {}) {
  let used = 0;
  const usage = {
    reserve: vi.fn<UsageRepository['reserve']>(async (_period, { size = 1, wanted, minimum }) => {
      const granted = Math.min(wanted, Math.floor((left - used) / size));
      if (granted < minimum || granted <= 0) return null;
      used += granted * size;
      return granted;
    }),
    release: vi.fn<UsageRepository['release']>(async (_period, amount) => {
      used = Math.max(used - amount, 0);
    }),
    get: async () => used,
  };
  const budget = createXBudget({
    usage,
    account: { id: 'account', userId: 'user' },
    limits: { perMonth: left, perSync },
    now: () => new Date('2026-06-01T00:00:00.000Z'),
  });
  return { usage, budget, used: () => used };
}

it('does not ask the database for something that this sync has no room for', async () => {
  const { budget, usage } = setUp({ perSync: 12_000 });
  expect(await budget.reserve(5_000, 10, 3)).toBeNull();
  expect(await budget.reserve(5_000, 0, 0)).toBeNull();
  expect(usage.reserve).not.toHaveBeenCalled();
  expect(await budget.reserve(5_000, 10, 1)).toBe(2);
  expect(await budget.reserve(5_000, 1, 1)).toBeNull();
  expect(usage.reserve).toHaveBeenCalledOnce();
});

it('never counts less than nothing, however much is given back', async () => {
  const { budget, used } = setUp({ perSync: 10_000 });
  expect(await budget.reserve(5_000, 1, 1)).toBe(1);
  await budget.release(50_000);
  await budget.release(-1);
  // Otherwise there would now be room for nine more.
  expect(await budget.reserve(5_000, 10, 1)).toBe(2);
  expect(used()).toBe(10_000);
});

it('shares the limit of a sync between calls that are made at the same time', async () => {
  const { budget, used } = setUp({ perSync: 25_000 });
  const granted = await Promise.all(Array.from({ length: 5 }, () => budget.reserve(5_000, 2, 1)));
  expect(granted).toEqual([2, 2, 1, null, null]);
  expect(used()).toBe(25_000);
});

it('only counts what the month had room for, and nothing if that failed', async () => {
  const { budget, usage } = setUp({ left: 15_000, perSync: 25_000 });
  usage.reserve.mockRejectedValueOnce(new Error('database is down'));
  await expect(budget.reserve(5_000, 5, 1)).rejects.toThrow('database is down');
  expect(await budget.reserve(5_000, 5, 1)).toBe(3);
  // The month is over, but not the limit of this sync, so the month is what says no.
  expect(await budget.reserve(5_000, 2, 1)).toBeNull();
  expect(usage.reserve).toHaveBeenCalledTimes(3);
  await budget.release(5_000);
  expect(await budget.reserve(5_000, 5, 1)).toBe(1);
});
