import { PlanLimitError, stableId, type Repositories, type Subscription } from '@social-crm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRepositories, openLocalDatabase, type DatabaseConnection } from '../src/index.js';
import { CREDENTIALS, fillFor, LATER, NO_PLAN, NOW, readAs, type Filled } from './support/exercise.js';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BEN = '00000000-0000-4000-8000-00000000000b';
const NOBODY = '00000000-0000-4000-8000-0000000000ff';

let connection: DatabaseConnection;
let repositories: Repositories;
let ana: Filled;
let ben: Filled;

beforeAll(async () => {
  connection = await openLocalDatabase();
  repositories = createRepositories(connection.db);
  ana = await fillFor(repositories, ANA);
  ben = await fillFor(repositories, BEN);
});
afterAll(() => connection.close());

/** Nothing, of whatever kind the answer is. */
const isEmpty = (value: unknown): boolean =>
  value === null || value === 0 || (Array.isArray(value) && value.length === 0);

describe('two users with the same kinds of data', () => {
  it('each see all of their own', async () => {
    for (const user of [ana, ben]) {
      const seen = await readAs(repositories, user.userId, user);
      expect(Object.entries(seen).filter(([, value]) => isEmpty(value))).toEqual([]);
      const other = user === ana ? ben : ana;
      const text = JSON.stringify(seen);
      for (const id of [other.userId, other.accountId, other.post.id, other.contact.id]) {
        expect(text).not.toContain(id);
      }
    }
  });

  it('see nothing of each other, even with the right ids', async () => {
    const own = await readAs(repositories, ben.userId, ben);
    const asked = await readAs(repositories, ben.userId, ana);
    // These need no id, so they show Ben's own.
    const general = new Set([
      ...['accounts', 'accountIds', 'feed', 'needingReply', 'contactByHandle', 'contacts'],
      ...['contactCount', 'tags', 'watched', 'briefings', 'attempt', 'subscriptions', 'tokens'],
    ]);
    for (const [name, value] of Object.entries(asked)) {
      if (general.has(name)) expect(value, name).toEqual(own[name as keyof typeof own]);
      else expect(isEmpty(value), name).toBe(true);
    }
    const stranger = await readAs(repositories, NOBODY, ana);
    expect(Object.entries(stranger).filter(([, value]) => !isEmpty(value))).toEqual([]);
  });

  it('cannot change anything of each other', async () => {
    const before = JSON.stringify(await readAs(repositories, ana.userId, ana));
    const { accounts, billing, comments, contacts, mcpTokens } = repositories;
    const { outbox, posts, syncStates, usage } = repositories;
    const { userId } = ben;

    await accounts.setStatus(userId, ana.accountId, 'revoked');
    await accounts.saveCredentials(userId, ana.accountId, { ...CREDENTIALS, encryptedAccessToken: 'x' });
    await outbox.markFailed(userId, ana.attemptId, 'X');
    await outbox.markCompleted(userId, ana.attemptId);
    await outbox.markSent(userId, ana.attemptId, ana.comment);
    await usage.release({ ...ana.spending, userId }, 3);
    expect(await posts.markTriaged(userId, ana.post.id)).toBeNull();
    expect(await contacts.delete(userId, ana.contact.id)).toBe(false);
    expect(await contacts.update(userId, ana.contact.id, () => ({ notes: 'x' }))).toBeNull();
    expect(await contacts.recordInteraction(userId, ana.contact.id, LATER)).toBeNull();
    expect(await contacts.retag(userId, [ana.contact.id], () => [])).toBe(ana.contact.id);
    expect(await mcpTokens.revoke(userId, ana.token.id)).toBe(false);

    const state = { newestPostIds: {}, at: LATER, status: 'ok' as const, errorCode: null };
    await expect(syncStates.save(userId, ana.accountId, state)).rejects.toThrow(/not of this user/);
    await expect(posts.saveMany(userId, [{ ...ana.post, body: 'x' }])).rejects.toThrow(/not of this/);
    // One of their own does not help.
    const mixed = [ben.comment, { ...ana.comment, body: 'x' }];
    await expect(comments.saveMany(userId, mixed)).rejects.toThrow(/not of this user/);
    const metric = {
      id: stableId('metric', ana.post.id, LATER),
      connectedAccountId: ben.accountId,
      postId: ana.post.id,
      capturedAt: LATER,
      likes: 99,
      comments: 99,
      shares: null,
      views: null,
      followers: null,
    };
    await expect(posts.saveMetrics(userId, [metric])).rejects.toThrow(/not of this user/);

    // An event that names the wrong user leaves the subscription with its owner.
    const [subscription] = await billing.listSubscriptions(ana.userId);
    if (!subscription) throw new Error('No subscription');
    await billing.handleEvent(
      { id: 'evt_wrong_user', type: 'x' },
      {
        userId,
        customerId: 'cus_other',
        observedAt: LATER,
        subscription: { ...subscription, status: 'canceled' },
      },
    );
    expect(JSON.stringify(await readAs(repositories, ana.userId, ana))).toBe(before);
  });
});

describe('users', () => {
  it('adds somebody once, however many of their first requests arrive together', async () => {
    const { users } = repositories;
    const id = '00000000-0000-4000-8000-00000000000c';
    const added = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        users.provision(id, new Date(Date.parse(NOW) + index).toISOString()),
      ),
    );
    expect(new Set(added.map((user) => user.id)).size).toBe(1);
    expect(new Set(added.map((user) => user.trialEndsAt)).size).toBe(1);
    // Coming back later does not start the trial again.
    expect(await users.provision(id, '2030-01-01T00:00:00.000Z')).toEqual(added[0]);
    expect(added[0]).toMatchObject({ authUserId: id, customerId: null, mcpMetaConsent: null });
  });

  it('keeps consent until it is taken back', async () => {
    const { users } = repositories;
    const consent = { grantedAt: NOW, version: '1' };
    await users.setMcpMetaConsent(ana.userId, consent);
    expect((await users.find(ana.userId))?.mcpMetaConsent).toEqual(consent);
    expect((await users.find(ben.userId))?.mcpMetaConsent).toBeNull();
    await users.setMcpMetaConsent(ana.userId, null);
    expect((await users.find(ana.userId))?.mcpMetaConsent).toBeNull();
  });
});

describe('billing', () => {
  const subscription = {
    id: 'sub_order',
    status: 'active',
    plan: 'creator' as const,
    interval: 'month' as const,
    addOns: { x_pack: 0, extra_whatsapp: 0 },
    currentPeriodEnd: LATER,
    cancelsAt: null,
  } satisfies Subscription;
  const find = async () =>
    (await repositories.billing.listSubscriptions(ana.userId)).find(({ id }) => id === 'sub_order');
  const update = (observedAt: string, change: Partial<Subscription> = {}) => ({
    userId: ana.userId,
    customerId: 'cus_ignored',
    observedAt,
    subscription: { ...subscription, ...change },
  });

  it('handles each event once, also if it arrives several times at once', async () => {
    const { billing } = repositories;
    const event = { id: 'evt_once', type: 'customer.subscription.updated' };
    expect(await billing.hasEvent('evt_once')).toBe(false);
    const handled = await Promise.all(
      Array.from({ length: 5 }, () => billing.handleEvent(event, update(NOW))),
    );
    expect(handled.filter(Boolean)).toHaveLength(1);
    expect(await billing.hasEvent('evt_once')).toBe(true);
    expect(await billing.handleEvent(event, update(LATER, { status: 'canceled' }))).toBe(false);
    expect((await find())?.status).toBe('active');
  });

  it('never replaces a newer state with an older one', async () => {
    const { billing, users } = repositories;
    await billing.handleEvent({ id: 'evt_new', type: 'x' }, update(LATER, { status: 'canceled' }));
    expect(await billing.handleEvent({ id: 'evt_old', type: 'x' }, update(NOW))).toBe(true);
    expect((await find())?.status).toBe('canceled');
    // And the first customer stays, because their portal is what the user knows.
    expect((await users.find(ana.userId))?.customerId).toBe(`cus_${ANA}`);
  });

  it('forgets an event whose update failed, so that it can be sent again', async () => {
    const { billing } = repositories;
    const event = { id: 'evt_failed', type: 'x' };
    await expect(billing.handleEvent(event, { ...update(LATER, { id: 'sub_new' }), userId: NOBODY })).rejects.toThrow();
    expect(await billing.hasEvent('evt_failed')).toBe(false);
    expect(await billing.handleEvent(event, null)).toBe(true);
  });
});

describe('limits of a plan, with many requests at once', () => {
  const connect = (key: string, platform: 'x' | 'threads', max: number | null, onX: number | null) =>
    repositories.accounts.connect(
      {
        id: stableId('account', platform, key),
        userId: ben.userId,
        platform,
        platformAccountId: key,
        handle: key,
        displayName: key,
      },
      CREDENTIALS,
      { connectedAccounts: max, xAccounts: onX },
    );

  it('connects as many accounts as there is room for, and always renews known ones', async () => {
    // Ben already has one, on X.
    const results = await Promise.all(['a', 'b', 'c', 'd'].map((key) => connect(key, 'threads', 3, 1)));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await connect('another', 'x', null, 1)).toBe(false);
    expect(await connect(BEN, 'x', 1, 0)).toBe(true);
    expect(await repositories.accounts.list(ben.userId)).toHaveLength(3);
    const oldest = await repositories.accounts.listOldestFirst(ben.userId);
    expect(oldest[0]?.id).toBe(ben.accountId);
  });

  it('keeps to the number of watched contacts, but lets go of some at any time', async () => {
    const { contacts } = repositories;
    const { userId } = ben;
    const limit = (max: number) => ({
      max,
      exceeded: () => new PlanLimitError('Full', 'watched_contacts', 'free', ['creator']),
    });
    const person = (key: string, tags = ['watchlist']) => ({
      displayName: key,
      notes: '',
      tags,
      handles: [{ platform: 'x' as const, handle: key }],
      ...NO_PLAN,
    });
    const created = await Promise.allSettled(
      ['p1', 'p2', 'p3', 'p4'].map((key) => contacts.create({ userId, ...person(key) }, { watched: limit(3) })),
    );
    expect(created.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(await contacts.count({ userId, tag: 'watchlist' })).toBe(3);
    // Those who are refused are not added at all.
    expect(await contacts.count({ userId })).toBe(3);

    const plain = await contacts.create({ userId, ...person('plain', []) }, { watched: limit(3) });
    const tag = () => ['watchlist'];
    await expect(contacts.retag(userId, [plain.id], tag, limit(3))).rejects.toThrow('Full');
    await expect(contacts.update(userId, plain.id, () => ({ tags: tag() }), limit(3))).rejects.toThrow('Full');
    await expect(
      contacts.createMissing(userId, [person('q1'), person('q2', [])], { watched: limit(3) }),
    ).rejects.toThrow('Full');
    expect(await contacts.findByHandle(userId, { platform: 'x', handle: 'q2' })).toBeNull();
    expect(await contacts.createMissing(userId, [person('q2', [])], { watched: limit(3) })).toMatchObject({ added: 1 });

    // After a smaller plan, there are more than allowed. Everything else still works.
    await contacts.update(userId, plain.id, () => ({ notes: 'x' }), limit(1));
    expect(await contacts.retag(userId, [ben.contact.id], () => [], limit(1))).toBeNull();
    expect(await contacts.count({ userId, tag: 'watchlist' })).toBe(2);
    await contacts.retag(userId, [ben.contact.id], tag);
    // The one who was added first counts, not the first by name.
    expect(await contacts.listWatchedHandles(userId, 'x', 1)).toEqual(['fan', 'me']);
    expect(await contacts.listWatchedHandles(userId, 'x', 0)).toEqual([]);
    expect(await contacts.listWatchedHandles(userId, 'x')).toHaveLength(4);
  });

  it('keeps to the number of contacts, and never touches those there are already', async () => {
    const { contacts } = repositories;
    const { userId } = ben;
    const before = await contacts.count({ userId });
    const total = (room: number) => ({
      total: {
        max: before + room,
        exceeded: () => new PlanLimitError('Full', 'contacts', 'free', ['creator']),
      },
    });
    const person = (key: string) => ({
      displayName: key,
      notes: '',
      tags: [],
      handles: [{ platform: 'linkedin' as const, handle: key }],
      ...NO_PLAN,
    });
    const names = async () =>
      (await contacts.list({ userId, search: 'total-', after: null, limit: 50 }))
        .map(({ displayName }) => displayName)
        .sort();

    const created = await Promise.allSettled(
      [1, 2, 3, 4].map((n) => contacts.create({ userId, ...person(`total-${n}`) }, total(2))),
    );
    expect(created.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(await names()).toHaveLength(2);

    // Of a list, as many as there is room for, from the start. Who is known takes no room.
    const [known = ''] = await names();
    const list = [known, 'total-a', 'total-b', 'total-c'].map(person);
    expect(await contacts.createMissing(userId, list, total(4))).toEqual({ added: 2, overLimit: 1 });
    expect(await names()).toEqual(expect.arrayContaining(['total-a', 'total-b']));
    expect(await names()).toHaveLength(4);
    await expect(contacts.createMissing(userId, list, total(4))).rejects.toThrow('Full');
    expect(await contacts.createMissing(userId, [person(known)], total(4))).toEqual({ added: 0, overLimit: 0 });

    // After a smaller plan, there are more than allowed.
    await expect(contacts.create({ userId, ...person('total-z') }, total(1))).rejects.toThrow('Full');
    expect(await names()).toHaveLength(4);
    // Nobody else's count.
    expect(await contacts.createMissing(ana.userId, [person('total-a')], total(9))).toMatchObject({ added: 1 });
  });

  it('gives out a limited number of tokens, and none works after it was revoked', async () => {
    const { mcpTokens } = repositories;
    const make = (key: string) =>
      mcpTokens.create({ userId: ben.userId, label: key, prefix: 'p', tokenHash: `t-${key}` }, 3);
    // There is one already.
    const made = await Promise.all(['1', '2', '3', '4'].map(make));
    expect(made.filter(Boolean)).toHaveLength(2);
    expect(await mcpTokens.findOwner(ben.tokenHash)).toBe(ben.userId);
    expect(await mcpTokens.findOwner('unknown')).toBeNull();
    expect(await mcpTokens.revoke(ben.userId, ben.token.id)).toBe(true);
    expect(await mcpTokens.findOwner(ben.tokenHash)).toBeNull();
    const revokedAt = (await mcpTokens.list(ben.userId)).find(({ id }) => id === ben.token.id)?.revokedAt;
    expect(revokedAt).not.toBeNull();
    expect(await mcpTokens.revoke(ben.userId, ben.token.id)).toBe(true);
    expect((await mcpTokens.list(ben.userId)).find(({ id }) => id === ben.token.id)?.revokedAt).toBe(revokedAt);
    expect(await make('5')).not.toBeNull();
  });
});

it('searches only the handles it may look at', async () => {
  const { contacts } = repositories;
  const query = { userId: ana.userId, search: '@fan', after: null, limit: 10 };
  await contacts.update(ana.userId, ana.contact.id, () => ({ displayName: 'Somebody' }));
  expect(await contacts.list(query)).toHaveLength(1);
  expect(await contacts.list({ ...query, searchHandlesOn: ['x'] })).toHaveLength(1);
  expect(await contacts.list({ ...query, searchHandlesOn: ['threads'] })).toEqual([]);
  expect(await contacts.list({ ...query, searchHandlesOn: [] })).toEqual([]);
});
