import {
  apiErrorSchema,
  contactDetailSchema,
  contactPageSchema,
  createAdapterRegistry,
  crmContactSchema,
  feedPageSchema,
  MockMetaAdapter,
  MockXAdapter,
  stableId,
  type CrmContact,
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
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServices, type Services } from '../src/index.js';
import { buildServer } from '../src/server.js';

const ORIGIN = 'http://localhost:3000';
const NOW = new Date('2026-06-15T12:00:00.000Z');
const MAYA = stableId('contact', SEED_USER_ID, 'maya');
const MISSING = stableId('contact', 'missing');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

let connection: DatabaseConnection;
let repositories: Repositories;
let services: Services;
let app: FastifyInstance;
let x: MockXAdapter;
const reportError = vi.fn();

beforeAll(async () => {
  connection = await openLocalDatabase();
});
afterAll(() => connection.close());

// Fresh data for each test, because most of them change contacts.
beforeEach(async () => {
  await connection.db.delete(schema.users);
  await seedDatabase(connection.db);
  repositories = createRepositories(connection.db);
  x = new MockXAdapter({ now: () => NOW });
  reportError.mockReset();
  services = createServices({
    repositories,
    adapters: createAdapterRegistry([new MockMetaAdapter({ now: () => NOW }), x]),
    now: () => NOW,
    reportError,
  });
  app = await buildServer({ services, userId: SEED_USER_ID, allowedOrigins: [ORIGIN] });
  return () => app.close();
});

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const send = (method: Method, url: string, payload?: InjectOptions['payload']) =>
  app.inject({ method, url, ...(payload !== undefined && { payload }) });

function expectError(response: { statusCode: number; json(): unknown }, status: number) {
  expect(response.statusCode).toBe(status);
  return apiErrorSchema.parse(response.json()).error;
}

async function create(payload: object): Promise<CrmContact> {
  const response = await send('POST', '/api/contacts', payload);
  expect(response.statusCode).toBe(201);
  return crmContactSchema.parse(response.json());
}
async function list(query = '') {
  const response = await send('GET', `/api/contacts${query}`);
  expect(response.statusCode).toBe(200);
  return contactPageSchema.parse(response.json());
}
async function get(contactId: string) {
  const response = await send('GET', `/api/contacts/${contactId}`);
  expect(response.statusCode).toBe(200);
  return contactDetailSchema.parse(response.json());
}
const names = (page: { items: CrmContact[] }) => page.items.map((contact) => contact.displayName);

describe('contacts over HTTP', () => {
  it('creates, reads, changes and deletes a contact', async () => {
    const created = await create({
      displayName: '  Dev Dispatch ',
      notes: 'Newsletter',
      tags: [' VIP', 'vip'],
      handles: [{ platform: 'x', handle: ' @DevDispatch ' }],
    });
    expect(created).toMatchObject({
      displayName: 'Dev Dispatch',
      tags: ['vip'],
      handles: [{ platform: 'x', handle: 'devdispatch' }],
      lastInteractionAt: null,
    });

    const detail = await get(created.id);
    expect(detail.recentPosts.length).toBeGreaterThan(0);
    expect(detail.recentPosts.every((post) => post.authorHandle === 'devdispatch')).toBe(true);
    expect(detail.recentPosts[0]?.contact?.id).toBe(created.id);

    const changed = await send('PATCH', `/api/contacts/${created.id}`, {
      tags: ['Brand'],
      lastInteractionAt: '2026-06-01T00:00:00Z',
    });
    expect(crmContactSchema.parse(changed.json())).toMatchObject({
      notes: 'Newsletter',
      tags: ['brand'],
      handles: created.handles,
      lastInteractionAt: '2026-06-01T00:00:00.000Z',
    });

    const feed = async () => feedPageSchema.parse((await send('GET', '/api/feed?limit=100')).json());
    const before = await feed();
    const deleted = await send('DELETE', `/api/contacts/${created.id}`);
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toBe('');
    expectError(await send('GET', `/api/contacts/${created.id}`), 404);
    const after = await feed();
    expect(after.items.map((post) => post.id)).toEqual(before.items.map((post) => post.id));
    expect(after.items.some((post) => post.contact?.id === created.id)).toBe(false);
  });

  it('searches, filters by tag and lists every tag regardless of filters', async () => {
    expect(names(await list('?q=%40MAYAmakes'))).toEqual(['Maya Okafor']);
    expect(names(await list('?q=sponsor'))).toEqual(['Northlight Studio']);
    expect(names(await list('?q=%20'))).toHaveLength(2);
    const watched = await list('?tag=Watchlist');
    expect(names(watched)).toEqual(['Northlight Studio']);
    expect(watched.tags).toEqual(['brand', 'collaborator', 'superfan', 'watchlist']);
    expect(names(await list('?q=maya&tag=watchlist'))).toEqual([]);
  });

  it('finds contacts that need follow-up, page by page', async () => {
    await create({ displayName: 'Recent' });
    const old = await create({ displayName: 'Old' });
    const recent = (await list('?q=recent')).items[0];
    await send('POST', `/api/contacts/${recent?.id}/interactions`, { timestamp: daysAgo(13) });
    await send('POST', `/api/contacts/${old.id}/interactions`, { timestamp: daysAgo(15) });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(
        `?staleDays=14&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      seen.push(...names(page));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toBe('Old');
    expect(seen).toEqual(expect.arrayContaining(['Maya Okafor', 'Northlight Studio']));
  });

  it('logs an interaction now or at a given time, but not in the future', async () => {
    const url = `/api/contacts/${MAYA}/interactions`;
    const earlier = await send('POST', url, { timestamp: daysAgo(3) });
    expect(earlier.json()).toMatchObject({ lastInteractionAt: daysAgo(3) });
    const now = await send('POST', url);
    expect(now.statusCode).toBe(200);
    expect(now.json()).toMatchObject({ lastInteractionAt: NOW.toISOString() });
    expectError(await send('POST', url, { timestamp: daysAgo(-1) }), 400);
    expectError(await send('PATCH', `/api/contacts/${MAYA}`, { lastInteractionAt: daysAgo(-1) }), 400);
    expect((await get(MAYA)).lastInteractionAt).toBe(NOW.toISOString());
  });

  it('answers 409 naming the conflict, and changes nothing', async () => {
    const before = await list();
    const handles = [{ platform: 'x', handle: '@MayaMakes' }];
    const northlight = stableId('contact', SEED_USER_ID, 'northlight');
    for (const response of [
      await send('POST', '/api/contacts', { displayName: 'Copy', handles }),
      await send('PATCH', `/api/contacts/${northlight}`, { displayName: 'Changed', handles }),
    ]) {
      expect(expectError(response, 409)).toEqual({
        code: 'HANDLE_TAKEN',
        message: '@mayamakes on X is already linked to Maya Okafor',
        conflict: {
          platform: 'x',
          handle: 'mayamakes',
          contactId: MAYA,
          contactName: 'Maya Okafor',
        },
      });
    }
    expect(await list()).toEqual(before);
  });

  it('answers 404 for an unknown contact', async () => {
    const url = `/api/contacts/${MISSING}`;
    for (const response of [
      await send('GET', url),
      await send('PATCH', url, { notes: 'x' }),
      await send('DELETE', url),
      await send('POST', `${url}/interactions`),
    ]) {
      expect(expectError(response, 404).code).toBe('NOT_FOUND');
    }
  });

  it.each<[string, Method, string, object?]>([
    ['a blank name', 'POST', '', { displayName: '  ' }],
    ['no body', 'POST', ''],
    ['an unknown platform', 'POST', '', { displayName: 'A', handles: [{ platform: 'myspace', handle: 'a' }] }],
    ['a handle with a space', 'POST', '', { displayName: 'A', handles: [{ platform: 'x', handle: 'a b' }] }],
    ['an empty handle', 'POST', '', { displayName: 'A', handles: [{ platform: 'x', handle: '@' }] }],
    ['an empty tag', 'POST', '', { displayName: 'A', tags: [' '] }],
    ['a blank new name', 'PATCH', `/${MAYA}`, { displayName: '' }],
    ['an update without changes', 'PATCH', `/${MAYA}`, {}],
    ['a malformed time', 'POST', `/${MAYA}/interactions`, { timestamp: 'yesterday' }],
    ['a malformed id', 'GET', '/nope'],
    ['malformed staleDays', 'GET', '?staleDays=soon'],
    ['empty staleDays', 'GET', '?staleDays='],
    ['fractional staleDays', 'GET', '?staleDays=1.5'],
    ['negative staleDays', 'GET', '?staleDays=-1'],
    ['a malformed cursor', 'GET', '?cursor=x'],
  ])('answers 400 for %s', async (_name, method, path, payload) => {
    expectError(await send(method, `/api/contacts${path}`, payload), 400);
  });

  it.each(['POST', 'PATCH', 'DELETE'] as const)('refuses %s from another site', async (method) => {
    const url = method === 'POST' ? '/api/contacts' : `/api/contacts/${MAYA}`;
    const payload = method === 'DELETE' ? {} : { payload: { displayName: 'Changed' } };
    const from = (origin: string) => app.inject({ method, url, headers: { origin }, ...payload });
    expect(expectError(await from('https://evil.example'), 403).code).toBe('ORIGIN_NOT_ALLOWED');
    expect(names(await list())).toContain('Maya Okafor');
    expect((await from(ORIGIN)).statusCode).toBeLessThan(300);
  });

  it('lets browsers send PATCH and DELETE from the web app', async () => {
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: `/api/contacts/${MAYA}`,
      headers: { origin: ORIGIN, 'access-control-request-method': 'DELETE' },
    });
    expect(preflight.headers['access-control-allow-methods']).toMatch(/PATCH.*DELETE/);
  });

  it('filters the feed by contact', async () => {
    const response = await send('GET', `/api/feed?limit=100&contactId=${MAYA}`);
    const { items } = feedPageSchema.parse(response.json());
    expect(new Set(items.map((post) => post.platform))).toEqual(
      new Set(['instagram', 'threads', 'x']),
    );
    expect(items.every((post) => post.contact?.id === MAYA)).toBe(true);
    expectError(await send('GET', '/api/feed?contactId=1'), 400);
  });
});

it("keeps one user's contacts from another", async () => {
  const input = { userId: stableId('user', 'other'), contactId: MAYA };
  const notFound = { code: 'NOT_FOUND', entity: 'contact' };
  await expect(services.crm.getContact(input)).rejects.toMatchObject(notFound);
  await expect(services.crm.updateContact({ ...input, notes: 'x' })).rejects.toMatchObject(notFound);
  await expect(services.crm.recordInteraction(input)).rejects.toMatchObject(notFound);
  await expect(services.crm.deleteContact(input)).rejects.toMatchObject(notFound);
  expect((await services.crm.listContacts({ userId: input.userId })).tags).toEqual([]);
});

it('reads a contact in the next sync as soon as it is tagged watchlist', async () => {
  const fetchPosts = vi.spyOn(x, 'fetchPosts');
  const watched = () =>
    fetchPosts.mock.calls.flatMap(([, query]) =>
      query.sourceType === 'watchlist' ? [query.watchedHandle] : [],
    );
  const { id } = await create({
    displayName: 'Dev Dispatch',
    handles: [{ platform: 'x', handle: '@DevDispatch' }],
  });
  await send('POST', '/api/sync');
  expect(watched()).toEqual([]);

  await send('PATCH', `/api/contacts/${id}`, { tags: [' WatchList '] });
  await send('POST', '/api/sync');
  expect(watched()).toEqual(['devdispatch']);
});

describe('replying to a contact', () => {
  const account = SEED_ACCOUNTS.xMain;
  async function mentionByMaya() {
    const { items } = await services.feed.listFeed({
      userId: SEED_USER_ID,
      connectedAccountIds: [account.id],
      feedSourceTypes: ['mention'],
    });
    const post = items[0];
    if (post?.contact?.id !== MAYA) throw new Error('Expected a mention by Maya');
    return post;
  }
  const reply = async (postId: string, key = 'key') =>
    app.inject({
      method: 'POST',
      url: `/api/posts/${postId}/replies`,
      headers: { 'idempotency-key': key },
      payload: { connectedAccountId: account.id, body: 'Thanks!' },
    });
  const statusOf = async (key = 'key') =>
    (await repositories.outbox.find(SEED_USER_ID, key))?.status;

  it('updates the last interaction, and repeating the request changes nothing', async () => {
    const publish = vi.spyOn(x, 'postReply');
    const post = await mentionByMaya();
    const first = await reply(post.id);
    expect(first.statusCode).toBe(201);
    expect((await get(MAYA)).lastInteractionAt).toBe(NOW.toISOString());

    await services.crm.updateContact({
      userId: SEED_USER_ID,
      contactId: MAYA,
      lastInteractionAt: daysAgo(5),
    });
    expect((await reply(post.id)).json()).toEqual(first.json());
    expect(publish).toHaveBeenCalledOnce();
    expect((await get(MAYA)).lastInteractionAt).toBe(daysAgo(5));
  });

  it.each(['findByHandle', 'recordInteraction'] as const)(
    'still succeeds when %s fails',
    async (method) => {
      const publish = vi.spyOn(x, 'postReply');
      const failure = new Error('database is down');
      vi.spyOn(repositories.contacts, method).mockRejectedValue(failure);
      const post = await mentionByMaya();

      const first = await reply(post.id);
      expect(first.statusCode).toBe(201);
      expect(await statusOf()).toBe('completed');
      expect(reportError).toHaveBeenCalledExactlyOnceWith(failure);
      expect((await reply(post.id)).json()).toEqual(first.json());
      expect(publish).toHaveBeenCalledOnce();
    },
  );

  it('does not count a reply that failed, but counts it once a retry succeeds', async () => {
    const post = await mentionByMaya();
    const save = vi.spyOn(repositories.comments, 'saveMany');
    save.mockRejectedValueOnce(new Error('database is down'));
    expect((await reply(post.id)).statusCode).toBe(500);
    expect(await statusOf()).toBe('sent_upstream');
    expect((await get(MAYA)).lastInteractionAt).toBeNull();

    expect((await reply(post.id)).statusCode).toBe(201);
    expect((await get(MAYA)).lastInteractionAt).toBe(NOW.toISOString());
  });
});
