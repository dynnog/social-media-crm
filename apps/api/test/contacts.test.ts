import {
  apiErrorSchema,
  commentThreadSchema,
  contactDetailSchema,
  contactPageSchema,
  createAdapterRegistry,
  crmContactSchema,
  feedPageSchema,
  feedPostSchema,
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
      await send('POST', `${url}/follow-up/complete`),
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
    ['a malformed followUpDue', 'GET', '?followUpDue=soon'],
    ['an unknown track', 'GET', '?pipelineTrack=sales'],
    ['a filter for a stage of another track', 'GET', '?pipelineTrack=brand&pipelineStage=asked'],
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
  await expect(services.crm.completeFollowUp(input)).rejects.toMatchObject(notFound);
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

describe('pipelines', () => {
  const patch = (change: object) => send('PATCH', `/api/contacts/${MAYA}`, change);
  const position = async () => {
    const { pipelineTrack, pipelineStage } = await get(MAYA);
    return [pipelineTrack, pipelineStage];
  };

  it('keeps contacts out of pipelines unless asked, and starts at the first stage', async () => {
    expect(await create({ displayName: 'Casual' })).toMatchObject({
      pipelineTrack: null,
      pipelineStage: null,
      nextFollowUpAt: null,
      nextFollowUpNote: null,
    });
    expect(await create({ displayName: 'Buyer', pipelineTrack: 'lead' })).toMatchObject({
      pipelineTrack: 'lead',
      pipelineStage: 'asked',
    });
  });

  it('moves between stages and tracks, and leaves when the track is cleared', async () => {
    expect(await position()).toEqual(['collab', 'building_rapport']);
    await patch({ pipelineStage: 'scheduled' });
    expect(await position()).toEqual(['collab', 'scheduled']);
    await patch({ notes: 'Unrelated' });
    expect(await position()).toEqual(['collab', 'scheduled']);
    await patch({ pipelineTrack: 'brand' });
    expect(await position()).toEqual(['brand', 'target']);
    await patch({ pipelineTrack: 'community', pipelineStage: 'superfan' });
    expect(await position()).toEqual(['community', 'superfan']);
    expect((await patch({ pipelineTrack: null })).statusCode).toBe(200);
    expect(await position()).toEqual([null, null]);
  });

  it.each([
    [{ pipelineTrack: 'brand', pipelineStage: 'warm_lead' }, /not a stage of the brand track/],
    [{ pipelineTrack: null, pipelineStage: 'pitched' }, /needs a pipelineTrack/],
    [{ pipelineStage: 'warm_lead' }, /not a stage of the collab track/],
    [{ pipelineStage: null }, /needs a stage/],
    [{ pipelineStage: 'closed' }, /pipelineStage/],
    [{ nextFollowUpAt: null, nextFollowUpNote: 'Call' }, /needs a nextFollowUpAt/],
    [{ nextFollowUpAt: 'soon' }, /nextFollowUpAt/],
  ])('answers 400 for %j, and changes nothing', async (change, message) => {
    const before = await get(MAYA);
    const error = expectError(await patch({ ...change, notes: 'Changed' }), 400);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toMatch(message);
    expect(await get(MAYA)).toEqual(before);
  });

  it('checks new contacts in the same way', async () => {
    for (const fields of [
      { pipelineStage: 'asked' },
      { pipelineTrack: 'lead', pipelineStage: 'target' },
      { nextFollowUpNote: 'Call' },
    ]) {
      expectError(await send('POST', '/api/contacts', { displayName: 'A', ...fields }), 400);
    }
    expect((await list()).items).toHaveLength(2);
  });

  it('lists a track or a stage', async () => {
    await create({ displayName: 'Buyer', pipelineTrack: 'lead', pipelineStage: 'customer' });
    await create({ displayName: 'Casual' });
    expect(names(await list('?pipelineTrack=lead'))).toEqual(['Buyer']);
    expect(names(await list('?pipelineTrack=brand&pipelineStage=warming_up'))).toEqual([
      'Northlight Studio',
    ]);
    expect(names(await list('?pipelineStage=customer'))).toEqual(['Buyer']);
    expect(names(await list('?pipelineTrack=community'))).toEqual([]);
  });
});

describe('follow-ups', () => {
  const complete = (contactId: string) =>
    send('POST', `/api/contacts/${contactId}/follow-up/complete`);
  const followUp = (displayName: string, days: number) =>
    create({ displayName, nextFollowUpAt: daysAgo(days), nextFollowUpNote: 'Call' });

  it('lists those that are due, earliest first, page by page', async () => {
    await followUp('Now', 0);
    await followUp('Yesterday', 1);
    await followUp('Tomorrow', -1);
    const first = await list('?followUpDue=true&limit=2');
    // Maya's demo follow-up is older than both.
    expect(names(first)).toEqual(['Maya Okafor', 'Yesterday']);
    const cursor = encodeURIComponent(first.nextCursor ?? '');
    const rest = await list(`?followUpDue=true&limit=2&cursor=${cursor}`);
    expect(names(rest)).toEqual(['Now']);
    expect(rest.nextCursor).toBeNull();
    expect((await list('?followUpDue=false')).items).toHaveLength(5);
  });

  it('completes one by logging the interaction and clearing it together', async () => {
    const { id } = await followUp('Ana', 2);
    const response = await complete(id);
    expect(response.statusCode).toBe(200);
    expect(crmContactSchema.parse(response.json())).toMatchObject({
      lastInteractionAt: NOW.toISOString(),
      nextFollowUpAt: null,
      nextFollowUpNote: null,
    });
    expect(names(await list('?followUpDue=true'))).not.toContain('Ana');
    // Repeating it, or completing none, only logs the interaction.
    expect((await complete(id)).json()).toEqual(response.json());
  });

  it('changes the time but keeps the note, and clears both together', async () => {
    const { id } = await followUp('Ana', 2);
    await send('PATCH', `/api/contacts/${id}`, { nextFollowUpAt: daysAgo(-7) });
    expect(await get(id)).toMatchObject({ nextFollowUpAt: daysAgo(-7), nextFollowUpNote: 'Call' });
    await send('PATCH', `/api/contacts/${id}`, { nextFollowUpNote: '  ' });
    expect((await get(id)).nextFollowUpNote).toBeNull();
    await send('PATCH', `/api/contacts/${id}`, { nextFollowUpNote: 'Write' });
    await send('PATCH', `/api/contacts/${id}`, { nextFollowUpAt: null });
    expect(await get(id)).toMatchObject({ nextFollowUpAt: null, nextFollowUpNote: null });
  });

  it('is not cleared by an ordinary interaction', async () => {
    const { id } = await followUp('Ana', 2);
    await send('POST', `/api/contacts/${id}/interactions`);
    expect((await get(id)).nextFollowUpAt).toBe(daysAgo(2));
  });
});

describe('needs reply', () => {
  const feed = async (query = '') => {
    const response = await send('GET', `/api/feed?limit=100${query}`);
    expect(response.statusCode).toBe(200);
    return feedPageSchema.parse(response.json());
  };
  const waiting = (query = '') => feed(`&needsReply=true${query}`);
  const triage = (postId: string) => send('POST', `/api/posts/${postId}/triage`);
  const thread = async (postId: string) =>
    commentThreadSchema.parse((await send('GET', `/api/posts/${postId}/comments`)).json());

  it('lists only posts with unanswered comments, and counts them on every page', async () => {
    const all = await feed();
    const expected = all.items.filter((post) => post.unansweredCount > 0);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(all.items.length);
    expect(expected.some((post) => post.replyCapability === 'deep_link_only')).toBe(false);
    // The demo has a watchlist post with a comment, which cannot be answered here.
    expect(
      all.items.some((post) => post.feedSourceType === 'watchlist' && post.commentCount > 0),
    ).toBe(true);

    expect(all.needsReplyCount).toBe(expected.length);
    expect(await waiting()).toEqual({
      items: expected,
      nextCursor: null,
      needsReplyCount: expected.length,
    });
    expect((await feed('&needsReply=false')).items).toEqual(all.items);
    expect((await waiting('&feedSourceType=watchlist')).items).toEqual([]);
    expectError(await send('GET', '/api/feed?needsReply=maybe'), 400);
  });

  it('pages, and combines with every other filter', async () => {
    const expected = (await waiting()).items;
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const response = await send('GET', `/api/feed?needsReply=true&limit=3${query}`);
      const page = feedPageSchema.parse(response.json());
      expect(page.needsReplyCount).toBe(expected.length);
      seen.push(...page.items.map((post) => post.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(expected.map((post) => post.id));

    const { id } = SEED_ACCOUNTS.instagramMain;
    const query = `&platform=instagram&connectedAccountId=${id}&feedSourceType=mention&contactId=${MAYA}`;
    const narrowed = await waiting(query);
    expect(narrowed.items).toHaveLength(1);
    expect(narrowed.needsReplyCount).toBe(1);
    expect(narrowed.items[0]).toMatchObject({
      platform: 'instagram',
      connectedAccountId: id,
      feedSourceType: 'mention',
      contact: { id: MAYA },
    });
  });

  it('clears a handled post until sync stores a new comment', async () => {
    const before = await waiting();
    const [post] = before.items;
    if (!post) throw new Error('No post');
    expect((await thread(post.id)).unansweredCount).toBe(post.unansweredCount);

    const response = await triage(post.id);
    expect(response.statusCode).toBe(200);
    expect(feedPostSchema.parse(response.json())).toMatchObject({ id: post.id, unansweredCount: 0 });
    expect((await triage(post.id)).statusCode).toBe(200);
    expect((await waiting()).items).toEqual(before.items.slice(1));
    expect((await thread(post.id)).unansweredCount).toBe(0);

    await send('POST', '/api/sync');
    expect((await waiting()).items).toEqual(before.items.slice(1));
    const [example] = (await thread(post.id)).items;
    if (!example) throw new Error('No comment');
    const { contact: _contact, ...comment } = example;
    await repositories.comments.saveMany(SEED_USER_ID, [
      { ...comment, id: stableId('comment', 'new'), platformCommentId: 'new', isOwn: false },
    ]);
    const after = await waiting();
    expect(after.items.map(({ id }) => id)).toEqual(before.items.map(({ id }) => id));
    expect(after.items[0]?.unansweredCount).toBe(1);
  });

  it('leaves the list once every comment is answered', async () => {
    const [post] = (await waiting('&feedSourceType=owned&platform=facebook')).items;
    if (!post) throw new Error('No post');
    const unanswered = post.unansweredCount;
    expect(unanswered).toBe(2);
    const reply = (parentCommentId: string | null) =>
      send('POST', `/api/posts/${post.id}/replies`, {
        connectedAccountId: post.connectedAccountId,
        parentCommentId,
        body: 'Thanks!',
      });
    const leo = (await thread(post.id)).items.find((c) => c.authorHandle === 'leo.lens');
    expect((await reply(leo?.id ?? null)).statusCode).toBe(201);
    expect((await thread(post.id)).unansweredCount).toBe(1);
    expect((await reply(null)).statusCode).toBe(201);
    expect((await waiting()).items.map(({ id }) => id)).not.toContain(post.id);
  });

  it("refuses other sites, unknown posts and other users' posts", async () => {
    const [post] = (await waiting()).items;
    const url = `/api/posts/${post?.id}/triage`;
    const foreign = await app.inject({
      method: 'POST',
      url,
      headers: { origin: 'https://evil.example' },
    });
    expect(expectError(foreign, 403).code).toBe('ORIGIN_NOT_ALLOWED');
    expectError(await triage(MISSING), 404);
    expectError(await triage('nope'), 400);
    await expect(
      services.feed.triagePost({ userId: stableId('user', 'other'), postId: post?.id ?? '' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'post' });
    expect((await waiting()).items[0]?.id).toBe(post?.id);
  });
});

describe('replying to a commenter', () => {
  const account = SEED_ACCOUNTS.xMain;
  /** Maya's mention, with a comment by Dev Dispatch; or the user's own post, with one by Maya. */
  async function openPost(source: 'mention' | 'owned') {
    const { items } = await services.feed.listFeed({
      userId: SEED_USER_ID,
      connectedAccountIds: [account.id],
      feedSourceTypes: [source],
    });
    for (const post of items) {
      const thread = commentThreadSchema.parse(
        (await send('GET', `/api/posts/${post.id}/comments`)).json(),
      );
      const comment = thread.items.find(({ isOwn }) => !isOwn);
      if (comment) return { post, comment, own: thread.items.find(({ isOwn }) => isOwn) };
    }
    throw new Error('No comment');
  }
  const reply = (postId: string, parentCommentId: string | null, key = 'key') =>
    app.inject({
      method: 'POST',
      url: `/api/posts/${postId}/replies`,
      headers: { 'idempotency-key': key },
      payload: { connectedAccountId: account.id, parentCommentId, body: 'Thanks!' },
    });
  const lastInteraction = async (contactId: string) => (await get(contactId)).lastInteractionAt;
  const saveDev = () =>
    create({
      displayName: 'Dev Dispatch',
      handles: [{ platform: 'x', handle: 'devdispatch' }],
      pipelineTrack: 'lead',
    });

  it('names the contact behind each comment, with their pipeline stage', async () => {
    const { post, comment } = await openPost('owned');
    expect(comment.contact).toEqual({
      id: MAYA,
      displayName: 'Maya Okafor',
      tags: ['collaborator', 'superfan'],
      pipelineTrack: 'collab',
      pipelineStage: 'building_rapport',
    });
    const other = await openPost('mention');
    expect(other.comment.contact).toBeNull();
    const dev = await saveDev();
    expect((await openPost('mention')).comment.contact).toMatchObject({
      id: dev.id,
      pipelineStage: 'asked',
    });
    expect(post.contact).toBeNull();
  });

  it('counts for the commenter, not for the author of the post', async () => {
    const dev = await saveDev();
    const { post, comment } = await openPost('mention');
    expect((await reply(post.id, comment.id)).statusCode).toBe(201);
    expect(await lastInteraction(dev.id)).toBe(NOW.toISOString());
    expect(await lastInteraction(MAYA)).toBeNull();
  });

  it('counts for the commenter on an own post', async () => {
    const { post, comment } = await openPost('owned');
    expect((await reply(post.id, comment.id)).statusCode).toBe(201);
    expect(await lastInteraction(MAYA)).toBe(NOW.toISOString());
  });

  it('counts for the author of the post if the commenter is not a contact', async () => {
    const { post, comment } = await openPost('mention');
    expect((await reply(post.id, comment.id)).statusCode).toBe(201);
    expect(await lastInteraction(MAYA)).toBe(NOW.toISOString());
  });

  it("looks up only the post's author when answering the user's own comment", async () => {
    const spy = vi.spyOn(repositories.contacts, 'findByHandle');
    const { post, own } = await openPost('owned');
    expect((await reply(post.id, own?.id ?? null)).statusCode).toBe(201);
    expect(spy).toHaveBeenCalledExactlyOnceWith(SEED_USER_ID, {
      platform: 'x',
      handle: post.authorHandle,
    });
  });

  it('still succeeds, once, when the contact cannot be updated', async () => {
    const publish = vi.spyOn(x, 'postReply');
    const failure = new Error('database is down');
    const { post, comment } = await openPost('owned');
    vi.spyOn(repositories.contacts, 'recordInteraction').mockRejectedValue(failure);

    const first = await reply(post.id, comment.id);
    expect(first.statusCode).toBe(201);
    expect((await repositories.outbox.find(SEED_USER_ID, 'key'))?.status).toBe('completed');
    expect(reportError).toHaveBeenCalledExactlyOnceWith(failure);
    expect((await reply(post.id, comment.id)).json()).toEqual(first.json());
    expect(publish).toHaveBeenCalledOnce();
  });

  it('counts for the commenter when a retry finishes storing the reply', async () => {
    const { post, comment } = await openPost('owned');
    const save = vi.spyOn(repositories.comments, 'saveMany');
    save.mockRejectedValueOnce(new Error('database is down'));
    expect((await reply(post.id, comment.id)).statusCode).toBe(500);
    expect(await lastInteraction(MAYA)).toBeNull();
    expect((await reply(post.id, comment.id)).statusCode).toBe(201);
    expect(await lastInteraction(MAYA)).toBe(NOW.toISOString());
  });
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
