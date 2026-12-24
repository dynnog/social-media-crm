import {
  apiErrorSchema,
  AuthExpiredError,
  contactPageSchema,
  createAdapterRegistry,
  feedPageSchema,
  feedSelectionResultSchema,
  linkedInImportResultSchema,
  MAX_LINKEDIN_CSV_BYTES,
  MockMetaAdapter,
  MockXAdapter,
  RateLimitError,
  stableId,
  X_COSTS,
  xFollowingImportResultSchema,
  type Repositories,
} from '@social-crm/core';
import {
  createRepositories,
  openLocalDatabase,
  schema,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServices, type ServiceDependencies } from '../src/index.js';
import { buildServer } from '../src/server.js';

const ORIGIN = 'http://localhost:3000';
/** Two hours after the newest demo posts, so that a window of days cuts the feed in two. */
const NOW = new Date('2026-01-15T14:00:00.000Z');
const MAYA = stableId('contact', SEED_USER_ID, 'maya');
const NORTHLIGHT = stableId('contact', SEED_USER_ID, 'northlight');
const MISSING = stableId('contact', 'missing');
const X = SEED_ACCOUNTS.xMain.id;

let connection: DatabaseConnection;
let repositories: Repositories;
let app: FastifyInstance;
let x: MockXAdapter;
let meta: MockMetaAdapter;

async function start(
  options: Partial<Pick<ServiceDependencies, 'quotas' | 'watchlistWindowDays' | 'now'>> = {},
) {
  x = new MockXAdapter({ now: () => NOW });
  meta = new MockMetaAdapter({ now: () => NOW });
  const services = createServices({
    repositories,
    adapters: createAdapterRegistry([meta, x]),
    now: () => NOW,
    ...options,
  });
  app = await buildServer({ services, userId: SEED_USER_ID, allowedOrigins: [ORIGIN] });
}

beforeAll(async () => {
  connection = await openLocalDatabase();
});
afterAll(() => connection.close());
beforeEach(async () => {
  await connection.db.delete(schema.users);
  await seedDatabase(connection.db);
  repositories = createRepositories(connection.db);
  await start();
  return () => app.close();
});

const post = (url: string, payload: object, origin?: string) =>
  app.inject({ method: 'POST', url, payload, ...(origin && { headers: { origin } }) });
function expectError(response: { statusCode: number; json(): unknown }, status: number) {
  expect(response.statusCode).toBe(status);
  return apiErrorSchema.parse(response.json()).error;
}
async function contacts(query = '') {
  const response = await app.inject(`/api/contacts?limit=100${query}`);
  return contactPageSchema.parse(response.json()).items;
}
const tagsOf = async (contactId: string) =>
  (await repositories.contacts.find(SEED_USER_ID, contactId))?.tags;

it.each(['feed-selection', 'import/linkedin-csv', 'import/x-following'])(
  'refuses POST /api/contacts/%s from another site',
  async (path) => {
    const before = await contacts();
    const following = vi.spyOn(x, 'fetchFollowing');
    const payload = {
      includeIds: [MAYA],
      csv: 'First Name,Last Name,URL\nA,B,https://www.linkedin.com/in/a',
      connectedAccountId: X,
    };
    const error = expectError(await post(`/api/contacts/${path}`, payload, 'https://evil.example'), 403);
    expect(error.code).toBe('ORIGIN_NOT_ALLOWED');
    expect(await contacts()).toEqual(before);
    expect(following).not.toHaveBeenCalled();
    expect((await post(`/api/contacts/${path}`, payload, ORIGIN)).statusCode).toBe(200);
  },
);

describe('POST /api/contacts/feed-selection', () => {
  const select = (payload: object) => post('/api/contacts/feed-selection', payload);
  const selected = async (payload: object) => {
    const response = await select(payload);
    expect(response.statusCode).toBe(200);
    return feedSelectionResultSchema.parse(response.json());
  };

  it('adds and removes contacts in one step, keeping their other tags', async () => {
    expect(await selected({ includeIds: [MAYA], excludeIds: [NORTHLIGHT] })).toEqual({
      added: 1,
      removed: 1,
      inFeed: 1,
    });
    expect(await tagsOf(MAYA)).toEqual(['collaborator', 'superfan', 'watchlist']);
    expect(await tagsOf(NORTHLIGHT)).toEqual(['brand']);
    // Again, nothing is left to change.
    expect(await selected({ includeIds: [MAYA, MAYA], excludeIds: [NORTHLIGHT] })).toEqual({
      added: 0,
      removed: 0,
      inFeed: 1,
    });
    expect(await selected({ includeIds: [NORTHLIGHT] })).toEqual({ added: 1, removed: 0, inFeed: 2 });
  });

  it('decides whose posts the next sync reads', async () => {
    const fetchPosts = vi.spyOn(x, 'fetchPosts');
    await selected({ includeIds: [MAYA] });
    await post('/api/sync', {});
    const watched = fetchPosts.mock.calls.flatMap(([, query]) => query.watchedHandle ?? []);
    expect(watched).toEqual(['mayamakes']);
  });

  it('changes nothing if any contact is missing or belongs to someone else', async () => {
    const response = await select({ includeIds: [MAYA, MISSING], excludeIds: [NORTHLIGHT] });
    expect(expectError(response, 404).code).toBe('NOT_FOUND');
    expect(await tagsOf(MAYA)).toEqual(['collaborator', 'superfan']);
    expect(await tagsOf(NORTHLIGHT)).toEqual(['brand', 'watchlist']);
  });

  it('rejects contradictions, too many at once and malformed ids', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => stableId('contact', String(index)));
    for (const payload of [
      { includeIds: [MAYA], excludeIds: [MAYA] },
      { includeIds: ids.slice(0, 101), excludeIds: ids.slice(101) },
      { includeIds: ['1'] },
      { includeIds: MAYA },
    ]) {
      expectError(await select(payload), 400);
    }
    expect(await selected({})).toEqual({ added: 0, removed: 0, inFeed: 1 });
  });

  it('respects the limit on tags, which clients rely on', async () => {
    const tags = Array.from({ length: 50 }, (_, index) => `t${index}`);
    await repositories.contacts.update(SEED_USER_ID, MAYA, () => ({ tags }));
    const error = expectError(await select({ includeIds: [MAYA] }), 400);
    expect(error.message).toContain('Maya Okafor already has 50 tags');
    expect(await tagsOf(MAYA)).toEqual(tags);
  });
});

describe('GET /api/feed?sinceDays', () => {
  const feed = async (query: string) => {
    const response = await app.inject(`/api/feed?${query}`);
    expect(response.statusCode).toBe(200);
    return feedPageSchema.parse(response.json());
  };

  it('combines with the other filters, the counts and pages', async () => {
    const all = (await feed('limit=100')).items;
    const since = new Date(NOW.getTime() - 86_400_000).toISOString();
    const recent = all.filter((item) => item.publishedAt >= since);
    expect(recent.length).toBeGreaterThan(2);
    expect(recent.length).toBeLessThan(all.length);
    const page = await feed('limit=100&sinceDays=1');
    expect(page.items).toEqual(recent);
    expect(page.needsReplyCount).toBe(recent.filter((item) => item.unansweredCount > 0).length);

    const watched = await feed('sinceDays=1&feedSourceType=watchlist&platform=instagram');
    expect(watched.items).toEqual(
      recent.filter((item) => item.feedSourceType === 'watchlist' && item.platform === 'instagram'),
    );
    expect(watched.items.length).toBeGreaterThan(0);

    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const part = await feed(`limit=2&sinceDays=1${cursor ? `&cursor=${cursor}` : ''}`);
      ids.push(...part.items.map((item) => item.id));
      cursor = part.nextCursor;
    } while (cursor);
    expect(ids).toEqual(recent.map((item) => item.id));
    expect((await feed('limit=100&sinceDays=3')).items).toHaveLength(all.length);
  });

  it.each(['0', '-1', '366', '1.5', 'x'])('rejects %s', async (days) => {
    expectError(await app.inject(`/api/feed?sinceDays=${days}`), 400);
  });
});

describe('the window for watched accounts', () => {
  const windows = () =>
    [x, meta].map((adapter) => vi.spyOn(adapter, 'fetchPosts').mock.calls.map(([, query]) => query));

  it.each([
    [undefined, '2026-01-12T14:00:00.000Z'],
    [10, '2026-01-05T14:00:00.000Z'],
  ])('with a setting of %s starts at %s, for watched accounts only', async (days, since) => {
    await app.close();
    await start(days === undefined ? {} : { watchlistWindowDays: days });
    windows();
    await post('/api/contacts/feed-selection', { includeIds: [MAYA] });
    await post('/api/sync', {});
    const queries = windows().flat();
    const watched = queries.filter((query) => query.sourceType === 'watchlist');
    expect(watched.map((query) => query.watchedHandle).sort()).toEqual([
      'maya.makes',
      'maya.makes',
      'mayamakes',
      'northlight.studio',
    ]);
    for (const query of watched) expect(query.since).toBe(since);
    // The user's own posts and mentions are read however old they are.
    for (const query of queries) {
      if (query.sourceType !== 'watchlist') expect(query.since).toBeUndefined();
    }
  });
});

describe('POST /api/contacts/import/linkedin-csv', () => {
  const CSV = [
    'Notes:',
    '"Some addresses are missing, ""sorry"""',
    '',
    'First Name,Last Name,URL,Email Address,Company,Position,Connected On',
    'Ana,Silva,https://www.linkedin.com/in/ana-silva,ana@example.com,"Acme, Inc.","VP, Engineering",1 Jan 2026',
    'Bo,Li,https://www.linkedin.com/in/bo-li,,,,1 Jan 2026',
    'Bo,Again,https://www.linkedin.com/in/BO-LI/,,,,1 Jan 2026',
    'No,Link,,,,,1 Jan 2026',
    'Bad,Link,javascript:alert(1),,,,1 Jan 2026',
  ].join('\r\n');
  const upload = (csv: unknown) => post('/api/contacts/import/linkedin-csv', { csv } as object);
  const imported = async (csv: string) => {
    const response = await upload(csv);
    expect(response.statusCode).toBe(200);
    return linkedInImportResultSchema.parse(response.json());
  };

  it('adds each person once, without e-mail addresses or the watchlist', async () => {
    expect(await imported(CSV)).toEqual({ imported: 2, skipped: 1, overLimit: 0, invalid: 2, totalRows: 5 });
    const ana = (await contacts('&q=ana-silva'))[0];
    expect(ana).toMatchObject({
      displayName: 'Ana Silva',
      notes: 'VP, Engineering at Acme, Inc.',
      tags: [],
      handles: [{ platform: 'linkedin', handle: 'ana-silva' }],
      lastInteractionAt: null,
    });
    expect(JSON.stringify(await contacts())).not.toContain('ana@example.com');
    // The first of two rows with the same profile.
    expect((await contacts('&q=bo-li')).map(({ displayName }) => displayName)).toEqual(['Bo Li']);
  });

  it('adds nothing the second time, and never changes a contact', async () => {
    await imported(CSV);
    const ana = (await contacts('&q=ana-silva'))[0];
    await repositories.contacts.update(SEED_USER_ID, ana?.id ?? '', () => ({ notes: 'Met in Oslo' }));
    const before = await contacts();
    expect(await imported(CSV)).toEqual({ imported: 0, skipped: 3, overLimit: 0, invalid: 2, totalRows: 5 });
    expect(await contacts()).toEqual(before);
  });

  it('has no limit on a personal installation', async () => {
    const rows = Array.from({ length: 40 }, (_, n) => `P${n},X,https://www.linkedin.com/in/p-${n},,,,`);
    const csv = ['First Name,Last Name,URL,Email Address,Company,Position,Connected On', ...rows].join('\n');
    expect(await imported(csv)).toMatchObject({ imported: 40, overLimit: 0 });
    expect((await post('/api/contacts', { displayName: 'One more' })).statusCode).toBe(201);
  });

  it('never leads sync to LinkedIn, not even for a watched contact', async () => {
    await imported(CSV);
    const ana = (await contacts('&q=ana-silva'))[0];
    await post('/api/contacts/feed-selection', { includeIds: [ana?.id], excludeIds: [NORTHLIGHT] });
    const spies = [vi.spyOn(x, 'fetchPosts'), vi.spyOn(meta, 'fetchPosts')];
    const report = (await post('/api/sync', {})).json<{ accounts: { status: string }[] }>();
    expect(report.accounts.every(({ status }) => status === 'ok')).toBe(true);
    for (const spy of spies) {
      expect(spy.mock.calls.every(([, query]) => query.watchedHandle === undefined)).toBe(true);
    }
    expect((await post('/api/briefings/generate', {})).statusCode).toBe(201);
  });

  it('refuses other files and those that are too large, saving nothing', async () => {
    const before = await contacts();
    expect(expectError(await upload('Name\nAna'), 400).message).toContain('Connections.csv');
    const rows = Array.from({ length: 2_001 }, (_, i) => `A,B,https://www.linkedin.com/in/a${i}`);
    expectError(await upload(['First Name,Last Name,URL', ...rows].join('\n')), 400);
    expectError(await upload('x'.repeat(MAX_LINKEDIN_CSV_BYTES + 1)), 400);
    expectError(await upload('x'.repeat(2 * MAX_LINKEDIN_CSV_BYTES)), 413);
    expectError(await upload(''), 400);
    expectError(await upload(7), 400);
    expect(await contacts()).toEqual(before);
  });
});

describe('POST /api/contacts/import/x-following', () => {
  const run = (payload: object = {}) =>
    post('/api/contacts/import/x-following', { connectedAccountId: X, ...payload });
  const imported = async (payload?: object) => {
    const response = await run(payload);
    expect(response.statusCode).toBe(200);
    return xFollowingImportResultSchema.parse(response.json());
  };
  const month = {
    userId: SEED_USER_ID,
    meter: 'x_spend' as const,
    accountId: X,
    period: '2026-01',
  };
  /** In accounts read, which cost a cent each. */
  const paidFor = async () => (await repositories.usage.get(month)) / X_COSTS.user;
  const cents = (amount: number) => amount * 10_000;

  it('adds whom the user follows, outside the feed, and leaves contacts alone', async () => {
    const maya = await repositories.contacts.find(SEED_USER_ID, MAYA);
    const fetchFollowing = vi.spyOn(x, 'fetchFollowing');
    expect(await imported()).toEqual({ imported: 4, skipped: 1, overLimit: 0, budgetLimited: false });
    expect(fetchFollowing.mock.calls[0]?.[1].limit).toBe(50);
    expect(await repositories.contacts.find(SEED_USER_ID, MAYA)).toEqual(maya);
    const coffee = (await contacts('&q=harborcoffee'))[0];
    expect(coffee).toMatchObject({
      displayName: 'Harbor Coffee',
      notes: 'Roasters by the water.',
      tags: [],
      handles: [{ platform: 'x', handle: 'harborcoffee' }],
    });
    expect(await paidFor()).toBe(5);
  });

  it('works once a month for each account, and again in the next', async () => {
    expect(await imported()).toMatchObject({ imported: 4 });
    const refused = expectError(await run(), 429);
    expect(refused.code).toBe('QUOTA_EXCEEDED');
    expect(refused.message).toContain('2026-02-01');
    expect(await paidFor()).toBe(5);
    // Another X account has an import of its own.
    expect(await imported({ connectedAccountId: SEED_ACCOUNTS.xBuilds.id })).toMatchObject({ skipped: 5 });

    for (const [time, status] of [
      ['2026-01-31T23:59:59.999Z', 429],
      ['2026-02-01T00:00:00.000Z', 200],
      ['2026-02-28T12:00:00.000Z', 429],
    ] as const) {
      await app.close();
      await start({ now: () => new Date(time) });
      expect((await run()).statusCode, time).toBe(status);
    }
  });

  it('is only used up once, even by two at the same moment', async () => {
    const both = await Promise.all([run(), run()]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 429]);
    expect(await paidFor()).toBe(5);
  });

  it('is not used up by an import that failed', async () => {
    vi.spyOn(x, 'fetchFollowing').mockRejectedValueOnce(new RateLimitError('x', null));
    expect(expectError(await run(), 429).code).toBe('RATE_LIMITED');
    expect(await imported()).toMatchObject({ imported: 4 });
  });

  it('adds the new ones to the feed only if asked to', async () => {
    await imported({ addToFeed: true });
    expect((await contacts('&tag=watchlist')).map(({ displayName }) => displayName).sort()).toEqual([
      'Dev Dispatch',
      'Harbor Coffee',
      'Northlight Studio',
      'Pixel & Pine',
      'Trail Notes',
    ]);
    expect(await tagsOf(MAYA)).toEqual(['collaborator', 'superfan']);
  });

  it.each([
    ['for the month', { perSync: cents(100), perMonth: cents(3) }],
    ['per import', { perSync: cents(3), perMonth: cents(100) }],
  ])('stops at the spending limit %s', async (_name, xSpend) => {
    await app.close();
    await start({ quotas: { xSpend } });
    expect(await imported()).toEqual({ imported: 2, skipped: 1, overLimit: 0, budgetLimited: true });
    expect(await paidFor()).toBe(3);
  });

  it('does not count as this month’s import if there was no money for it', async () => {
    await repositories.usage.reserve(month, { wanted: 1, minimum: 1, cap: cents(500), size: cents(500) });
    expect(await imported()).toEqual({ imported: 0, skipped: 0, overLimit: 0, budgetLimited: true });
    await repositories.usage.release(month, cents(1));
    // Sync, replies and imports share the limit, so there is only room for one.
    expect(await imported()).toEqual({ imported: 0, skipped: 1, overLimit: 0, budgetLimited: true });
    expectError(await run(), 429);
  });

  it('does not blame a limit that left room for everyone', async () => {
    await app.close();
    await start({ quotas: { xSpend: { perSync: cents(20), perMonth: cents(100) } } });
    expect(await imported({ limit: 50 })).toEqual({ imported: 4, skipped: 1, overLimit: 0, budgetLimited: false });
    expect(await paidFor()).toBe(5);
  });

  it('checks the account and the limit before it reads anything', async () => {
    const fetchFollowing = vi.spyOn(x, 'fetchFollowing');
    for (const limit of [0, 101, 1.5, '50']) expectError(await run({ limit }), 400);
    expectError(await run({ connectedAccountId: MISSING }), 404);
    const other = await run({ connectedAccountId: SEED_ACCOUNTS.instagramMain.id });
    expect(expectError(other, 400).code).toBe('PLATFORM_MISMATCH');
    await repositories.accounts.setStatus(SEED_USER_ID, X, 'expired');
    expect(expectError(await run(), 409).code).toBe('AUTH_EXPIRED');
    expect(fetchFollowing).not.toHaveBeenCalled();
  });

  it('asks to reconnect once X refuses the login', async () => {
    vi.spyOn(x, 'fetchFollowing').mockRejectedValue(new AuthExpiredError('x', X));
    expectError(await run(), 409);
    expect((await repositories.accounts.find(SEED_USER_ID, X))?.status).toBe('expired');
  });
});
