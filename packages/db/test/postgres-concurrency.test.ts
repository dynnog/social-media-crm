/**
 * What only a real Postgres server can show: PGlite has a single connection, so nothing in it
 * ever happens at the same time. Set `POSTGRES_TEST_URL` to run these, for example to the
 * database of `pnpm db:up`. They work in a schema of their own and remove it afterwards.
 */
import { randomBytes } from 'node:crypto';
import { stableId, type Repositories } from '@social-crm/core';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectPostgres, tablesOf } from '../src/client.js';
import {
  createDatabase,
  createRepositories,
  migratePostgres,
  type DatabaseConnection,
} from '../src/index.js';
import { CREDENTIALS, fillFor, LATER, NO_PLAN, NOW, type Filled } from './support/exercise.js';

const url = process.env['POSTGRES_TEST_URL'];
const AT_ONCE = 20;

/** Databases on other machines can hold real data, so those need a second setting. */
function assertMayTest(address: string): void {
  const { hostname } = new URL(address);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  if (!isLocal && process.env['POSTGRES_TEST_ALLOW_REMOTE'] !== 'true') {
    throw new Error(
      'POSTGRES_TEST_URL is on another machine. If it is a test database, set POSTGRES_TEST_ALLOW_REMOTE=true.',
    );
  }
}

const many = <T>(run: (index: number) => Promise<T>): Promise<T[]> =>
  Promise.all(Array.from({ length: AT_ONCE }, (_, index) => run(index)));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (!url) {
  console.warn('SKIPPED: postgres-concurrency.test.ts needs POSTGRES_TEST_URL, and there is none.');
}

describe.skipIf(!url)('several connections to one Postgres server', () => {
  const schemaName = `social_crm_test_${randomBytes(6).toString('hex')}`;
  let first: DatabaseConnection;
  let second: DatabaseConnection;
  let one: Repositories;
  let two: Repositories;
  let user: Filled;
  /** Alternates between two separate pools, like two servers of the API. */
  const either = (index: number) => (index % 2 === 0 ? one : two);

  beforeAll(async () => {
    if (!url) return;
    assertMayTest(url);
    // Two deployments that start together.
    const applied = await Promise.all([migratePostgres(url, schemaName), migratePostgres(url, schemaName)]);
    expect(applied.sort((a, b) => a - b)[0]).toBe(0);
    first = createDatabase(url, { schemaName });
    second = createDatabase(url, { schemaName });
    [one, two] = [createRepositories(first.db), createRepositories(second.db)];
    user = await fillFor(one, '00000000-0000-4000-8000-00000000000a');
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    if (!url || !schemaName.startsWith('social_crm_test_')) return;
    const client = connectPostgres(url, { max: 1 });
    await client`drop schema if exists ${client(schemaName)} cascade`;
    await client.end();
  });

  it('really uses different connections', async () => {
    const pid = async ({ db }: DatabaseConnection) =>
      JSON.stringify(await db.execute(sql`select pg_backend_pid() as pid`));
    expect(await pid(first)).not.toBe(await pid(second));
  });

  it('makes a reservation wait for the one before it, and then sees what that left', async () => {
    const { usageLedger } = tablesOf(first.db);
    const usage = { userId: user.userId, meter: 'ai_draft', period: '2026-06' } as const;
    await one.usage.reserve(usage, { wanted: 1, minimum: 1, cap: 10 });
    let isDone = false;
    let waiting: Promise<number | null> | undefined;
    await first.db.transaction(async (tx) => {
      const isRow = and(eq(usageLedger.userId, usage.userId), eq(usageLedger.meter, usage.meter));
      await tx.select().from(usageLedger).where(isRow).for('update');
      waiting = two.usage.reserve(usage, { wanted: 8, minimum: 1, cap: 10 }).finally(() => {
        isDone = true;
      });
      await pause(300);
      expect(isDone).toBe(false);
      await tx.update(usageLedger).set({ used: 7 }).where(isRow);
    });
    expect(await waiting).toBe(3);
    expect(await one.usage.get(usage)).toBe(10);
  });

  it('never goes past a limit', async () => {
    const usage = { userId: user.userId, meter: 'x_spend', accountId: 'race', period: '2026-07' } as const;
    const size = 5_000;
    const granted = await many((index) =>
      either(index).usage.reserve(usage, { size, wanted: 3, minimum: 1, cap: 100_000 }),
    );
    expect(granted.reduce<number>((sum, items) => sum + (items ?? 0), 0)).toBe(20);
    expect(granted.filter((items) => items === null).length).toBeGreaterThan(0);
    expect(await one.usage.get(usage)).toBe(100_000);
    await many((index) => either(index).usage.release(usage, size));
    expect(await one.usage.get(usage)).toBe(0);
  });

  it('lets exactly one of many attempts send a reply', async () => {
    const { post, accountId, userId } = user;
    const request = { connectedAccountId: accountId, postId: post.id, parentCommentId: null, body: 'Hi' };
    const claim = () => many((index) => either(index).outbox.claim(userId, 'race', request));
    const [id, ...others] = (await claim()).filter((claimed) => claimed !== null);
    if (!id) throw new Error('Nobody got it');
    expect(others).toEqual([]);
    await one.outbox.markFailed(userId, id, 'RATE_LIMITED');
    // The same when a failed one is tried again.
    expect((await claim()).filter((claimed) => claimed !== null)).toEqual([id]);
  });

  it('adds a new user once', async () => {
    const id = '00000000-0000-4000-8000-00000000000d';
    const users = await many((index) => either(index).users.provision(id, LATER));
    expect(new Set(users.map((added) => added.id)).size).toBe(1);
  });

  it('handles an event once', async () => {
    const event = { id: 'evt_race', type: 'invoice.paid' };
    const handled = await many((index) => either(index).billing.handleEvent(event, null));
    expect(handled.filter(Boolean)).toHaveLength(1);
  });

  it('keeps to the limits of a plan', async () => {
    const { userId } = user;
    const connected = await many((index) =>
      either(index).accounts.connect(
        {
          id: stableId('account', 'threads', String(index)),
          userId,
          platform: 'threads',
          platformAccountId: String(index),
          handle: `t${index}`,
          displayName: 'T',
        },
        CREDENTIALS,
        { connectedAccounts: 5, xAccounts: 0 },
      ),
    );
    // One was there before.
    expect(connected.filter(Boolean)).toHaveLength(4);

    const created = await Promise.allSettled(
      Array.from({ length: AT_ONCE }, (_, index) =>
        either(index).contacts.create(
          { userId, displayName: 'W', notes: '', tags: ['watchlist'], handles: [], ...NO_PLAN },
          { watched: { max: 6, exceeded: () => new Error('Full') } },
        ),
      ),
    );
    expect(created.filter(({ status }) => status === 'fulfilled')).toHaveLength(5);
    expect(await one.contacts.count({ userId, tag: 'watchlist' })).toBe(6);

    const before = await one.contacts.count({ userId });
    const total = { max: before + 5, exceeded: () => new Error('Full') };
    const imported = await many((index) =>
      either(index)
        .contacts.createMissing(
          userId,
          ['a', 'b'].map((key) => ({
            displayName: 'I',
            notes: '',
            tags: [],
            handles: [{ platform: 'linkedin' as const, handle: `${key}-${index}` }],
            ...NO_PLAN,
          })),
          { total },
        )
        .catch(() => null),
    );
    expect(imported.reduce((sum, result) => sum + (result?.added ?? 0), 0)).toBe(5);
    expect(await one.contacts.count({ userId })).toBe(before + 5);

    const tokens = await many((index) =>
      either(index).mcpTokens.create({ userId, label: 'T', prefix: 'p', tokenHash: `r${index}` }, 4),
    );
    expect(tokens.filter(Boolean)).toHaveLength(3);
  });

  it('keeps the newest state of a subscription, in whatever order events are handled', async () => {
    await many((index) =>
      either(index).billing.handleEvent(
        { id: `evt_order_${index}`, type: 'customer.subscription.updated' },
        {
          userId: user.userId,
          customerId: 'cus_1',
          observedAt: new Date(Date.parse(NOW) + index * 1_000).toISOString(),
          subscription: {
            id: 'sub_order',
            status: 'active',
            plan: 'creator',
            interval: 'month',
            addOns: { x_pack: index, extra_whatsapp: 0 },
            currentPeriodEnd: null,
            cancelsAt: null,
          },
        },
      ),
    );
    const [subscription] = (await one.billing.listSubscriptions(user.userId)).filter(
      ({ id }) => id === 'sub_order',
    );
    expect(subscription?.addOns.x_pack).toBe(AT_ONCE - 1);
  });
});
