import {
  AiProviderError,
  aiBriefingSchema,
  apiErrorSchema,
  briefingPageSchema,
  capabilitiesSchema,
  ConflictError,
  createAdapterRegistry,
  latestBriefingSchema,
  MockAiProvider,
  MockMetaAdapter,
  MockXAdapter,
  repurposeResultSchema,
  stableId,
  type AiProvider,
  type BriefingContext,
  type FeedPost,
  type NewContact,
  type Repositories,
} from '@social-crm/core';
import {
  createRepositories,
  ensureLocalUser,
  openLocalDatabase,
  schema,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeHttp } from '../../../packages/core/test/support/fake-http.js';
import { createServices, DEFAULT_QUOTAS, type Quotas, type Services } from '../src/index.js';
import { readConfig } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { startScheduler } from '../src/scheduler.js';
import { buildServer } from '../src/server.js';
import { comparePerformance } from '../src/services/briefing-context.js';
import type { BriefingSchedule } from '../src/services/briefing.service.js';

const ORIGIN = 'http://localhost:3000';
const NOW = new Date('2026-02-20T12:00:00.000Z');
const USER = { userId: SEED_USER_ID };
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

let connection: DatabaseConnection;
let repositories: Repositories;
let ai: AiProvider;
let now: Date;
let services: Services;
let app: FastifyInstance;
let logged: string;
/** Every way to write to or read from a platform. */
const adapters = [new MockMetaAdapter(), new MockXAdapter()];
const platformCalls = adapters.flatMap((adapter) =>
  (['postReply', 'fetchPosts', 'fetchComments'] as const).map((method) => vi.spyOn(adapter, method)),
);

/** Most tests are not about the limits, so these are out of the way. */
const PLENTY: Partial<Quotas> = { manualBriefingsPerDay: 50 };

async function start(
  schedule: Partial<BriefingSchedule> = {},
  clock: () => Date = () => now,
  quotas = PLENTY,
): Promise<void> {
  services = createServices({
    repositories,
    adapters: createAdapterRegistry(adapters),
    ai,
    briefingSchedule: { enabled: true, hour: 8, timeZone: 'UTC', ...schedule },
    quotas,
    now: clock,
  });
  await app?.close();
  app = await buildServer({
    services,
    userId: SEED_USER_ID,
    allowedOrigins: [ORIGIN],
    log: { write: (line) => void (logged += line) },
  });
}

beforeAll(async () => {
  connection = await openLocalDatabase();
});
afterAll(async () => {
  await app.close();
  await connection.close();
});
beforeEach(async () => {
  await connection.db.delete(schema.users);
  await seedDatabase(connection.db);
  repositories = createRepositories(connection.db);
  ai = new MockAiProvider();
  now = NOW;
  logged = '';
  for (const call of platformCalls) call.mockClear();
  await start();
});
// Holds for every test here: AI features only read what is stored.
afterEach(() => {
  for (const call of platformCalls) expect(call).not.toHaveBeenCalled();
});

const send = (method: 'GET' | 'POST', url: string, payload?: object, origin?: string) =>
  app.inject({ method, url, ...(payload && { payload }), ...(origin && { headers: { origin } }) });
function expectError(response: { statusCode: number; json(): unknown }, status: number) {
  expect(response.statusCode).toBe(status);
  return apiErrorSchema.parse(response.json()).error;
}
const addContact = (displayName: string, fields: Partial<NewContact> = {}) =>
  repositories.contacts.create({
    ...USER,
    displayName,
    notes: 'PRIVATE NOTES',
    tags: [],
    handles: [],
    pipelineTrack: null,
    pipelineStage: null,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
    ...fields,
  });
const generate = async () => {
  const response = await send('POST', '/api/briefings/generate');
  expect(response.statusCode).toBe(201);
  return aiBriefingSchema.parse(response.json());
};

describe('what a briefing is based on', () => {
  it('agrees with the feed and the contacts', async () => {
    const feed = await services.feed.listFeed({ ...USER, limit: 100 });
    const waiting = feed.items.filter((post) => post.unansweredCount > 0);
    const { context, content } = await generate();

    expect(context.accountCount).toBe(6);
    expect(context.unanswered.postCount).toBe(feed.needsReplyCount);
    expect(context.unanswered.commentCount).toBe(
      waiting.reduce((sum, post) => sum + post.unansweredCount, 0),
    );
    const { comments } = context.unanswered;
    expect(comments).toHaveLength(10);
    const times = comments.map((comment) => comment.publishedAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(comments.every(({ postId }) => waiting.some((post) => post.id === postId))).toBe(true);
    expect(comments.find(({ authorHandle }) => authorHandle === 'maya.makes')?.contact).toMatchObject({
      displayName: 'Maya Okafor',
      pipelineStage: 'building_rapport',
    });

    expect(context.followUps).toMatchObject({
      dueCount: 1,
      due: [{ contact: { displayName: 'Maya Okafor' }, nextFollowUpNote: expect.any(String) as string }],
    });
    expect(context.pipeline).toEqual([
      { track: 'brand', stage: 'warming_up', count: 1 },
      { track: 'collab', stage: 'building_rapport', count: 1 },
    ]);
    expect(content.priorityActions.length).toBeGreaterThan(0);
  });

  it('mentions each neglected contact once, and leaves out the rest', async () => {
    const quiet = async (name: string, days: number, fields: Partial<NewContact>) => {
      const { id } = await addContact(name, fields);
      await repositories.contacts.recordInteraction(SEED_USER_ID, id, daysAgo(days));
    };
    await connection.db.delete(schema.crmContacts);
    await quiet('Stalled', 30, { pipelineTrack: 'lead', pipelineStage: 'asked', tags: ['vip'] });
    await quiet('Stalled longer', 60, { pipelineTrack: 'lead', pipelineStage: 'asked' });
    await quiet('Active', 3, { pipelineTrack: 'lead', pipelineStage: 'asked', tags: ['vip'] });
    await quiet('Finished', 90, { pipelineTrack: 'lead', pipelineStage: 'advocate' });
    await quiet('Quiet VIP', 20, { tags: ['vip'] });
    await quiet('Quiet watched', 15, { tags: ['watchlist'] });
    await quiet('Quiet nobody', 90, {});
    // Never contacted, but only just added.
    await connection.db
      .insert(schema.crmContacts)
      .values({ ...USER, displayName: 'New VIP', tags: ['vip'], createdAt: new Date(daysAgo(1)) });
    await quiet('Due', 40, { tags: ['vip'], nextFollowUpAt: daysAgo(1) });
    await quiet('Later', 40, { nextFollowUpAt: daysAgo(-1) });

    const { context } = await generate();
    const names = (items: { contact: { displayName: string } }[]) =>
      items.map(({ contact }) => contact.displayName);
    expect(names(context.followUps.due)).toEqual(['Due']);
    expect(names(context.stalled)).toEqual(['Stalled longer', 'Stalled']);
    expect(context.stalled[1]?.quietDays).toBe(30);
    expect(names(context.outOfTouch)).toEqual(['Quiet VIP', 'Quiet watched']);
    expect(context.pipeline).toEqual([
      { track: 'lead', stage: 'asked', count: 3 },
      { track: 'lead', stage: 'advocate', count: 1 },
    ]);
    expect(JSON.stringify(context)).not.toContain('PRIVATE NOTES');
  });

  it('works without any accounts, posts or contacts', async () => {
    await connection.db.delete(schema.users);
    await ensureLocalUser(connection.db);
    const { context, content } = await generate();
    expect(context).toEqual({
      lastSyncedAt: null,
      accountCount: 0,
      unanswered: { commentCount: 0, postCount: 0, comments: [] },
      followUps: { dueCount: 0, due: [] },
      stalled: [],
      outOfTouch: [],
      pipeline: [],
      performance: [],
    });
    expect(content.summary).toMatch(/All clear/);
  });
});

describe('comparing performance', () => {
  const post = (key: string, likes: number | null, commentCount = 0): FeedPost => ({
    id: stableId('post', key),
    connectedAccountId: SEED_ACCOUNTS.xMain.id,
    platform: 'x',
    platformPostId: key,
    feedSourceType: 'owned',
    replyCapability: 'inline_api',
    externalUrl: 'https://x.com/a/status/1',
    mediaType: 'text',
    mediaUrls: [],
    title: null,
    body: key,
    authorHandle: 'a',
    authorDisplayName: 'A',
    publishedAt: daysAgo(1),
    commentCount,
    metrics: { likes, shares: null, views: null },
    contact: null,
    unansweredCount: 0,
    lastTriagedAt: null,
  });
  const compare = (...posts: FeedPost[]) => comparePerformance('x', posts);

  it('compares the latest posts with those before them', () => {
    const older = Array.from({ length: 5 }, (_, index) => post(`old${index}`, 10));
    expect(compare(post('a', 20, 10), post('b', 10), post('c', 20), ...older)).toMatchObject({
      recent: { posts: 3, average: 20 },
      baseline: { posts: 5, average: 10 },
      changePercent: 100,
      topPost: { excerpt: 'a', engagement: 30 },
    });
    expect(compare(post('new', 5), post('old', 10))).toMatchObject({
      changePercent: -50,
      topPost: { excerpt: 'old' },
    });
  });

  it('never divides by zero or by nothing', () => {
    expect(compare()).toBeNull();
    expect(compare({ ...post('a', 1), metrics: null }, post('b', null))).toBeNull();
    expect(compare(post('only', 5))).toMatchObject({ baseline: null, changePercent: null });
    expect(compare(post('new', 5), post('old', 0))).toMatchObject({
      baseline: { posts: 1, average: 0 },
      changePercent: null,
    });
    expect(compare(post('new', 0), post('old', 0))).toMatchObject({ changePercent: null });
  });

  it('is part of the briefing, for each connected platform', async () => {
    const { context } = await generate();
    // The same as without a briefing.
    expect(await services.briefings.getPerformance(USER)).toEqual(context.performance);
    expect(context.performance.map(({ platform }) => platform).sort()).toEqual([
      'facebook',
      'instagram',
      'threads',
      'x',
    ]);
    // One new post with 420 likes, 42 shares and 4 comments; one older with 980, 98 and 1.
    expect(context.performance.find(({ platform }) => platform === 'facebook')).toMatchObject({
      recent: { posts: 1, average: 466 },
      baseline: { posts: 1, average: 1_079 },
      changePercent: -57,
      topPost: { engagement: 1_079 },
    });
  });
});

describe('briefings over HTTP', () => {
  it('stores what it generates, and lists it newest first', async () => {
    expect((await send('GET', '/api/briefings/latest')).json()).toEqual({ briefing: null });
    const first = await generate();
    expect(first).toMatchObject({
      kind: 'on_demand',
      briefingDate: '2026-02-20',
      provider: 'mock',
      model: 'mock',
      createdAt: NOW.toISOString(),
    });
    now = new Date(NOW.getTime() + 60_000);
    // As often as the user likes, also on the same day.
    const second = await generate();
    const latest = latestBriefingSchema.parse((await send('GET', '/api/briefings/latest')).json());
    expect(latest.briefing).toEqual(second);

    const page = briefingPageSchema.parse((await send('GET', '/api/briefings?limit=1')).json());
    expect(page.items).toEqual([second]);
    const cursor = encodeURIComponent(page.nextCursor ?? '');
    const rest = briefingPageSchema.parse((await send('GET', `/api/briefings?cursor=${cursor}`)).json());
    expect(rest).toEqual({ items: [first], nextCursor: null });
    expectError(await send('GET', '/api/briefings?limit=0'), 400);
  });

  it('keeps an old briefing as it was when the data changes', async () => {
    const briefing = await generate();
    await connection.db.delete(schema.crmContacts);
    const latest = latestBriefingSchema.parse((await send('GET', '/api/briefings/latest')).json());
    expect(latest.briefing).toEqual(briefing);
  });

  it("does not show one user's briefings to another", async () => {
    await generate();
    const other = { userId: stableId('user', 'other') };
    expect(await services.briefings.getLatestBriefing(other)).toBeNull();
    expect((await services.briefings.listBriefings(other)).items).toEqual([]);
  });

  it('writes one at a time', async () => {
    let finish = () => {};
    const written = new Promise<void>((resolve) => (finish = resolve));
    const mock = new MockAiProvider();
    ai = {
      name: 'mock',
      model: 'slow',
      generateRepurposeDrafts: (request) => mock.generateRepurposeDrafts(request),
      async generateBriefing(context) {
        await written;
        return mock.generateBriefing(context);
      },
    };
    await start();
    const first = services.briefings.generateBriefing(USER);
    expect(expectError(await send('POST', '/api/briefings/generate'), 409).code).toBe('CONFLICT');
    finish();
    await first;
    await generate();
  });

  it('never stores or shows what the provider made up', async () => {
    const real = new MockAiProvider();
    const invented = { ref: 'comment-99', title: 'Invented', detail: 'Invented' };
    ai = {
      name: 'mock',
      model: 'liar',
      generateRepurposeDrafts: (request) => real.generateRepurposeDrafts(request),
      generateBriefing: async (context: BriefingContext) => ({
        ...(await real.generateBriefing(context)),
        priorityActions: [invented],
      }),
    };
    await start();
    expect((await generate()).content.priorityActions).toEqual([]);
  });

  it.each([
    ['AI_RATE_LIMITED', 429],
    ['AI_SPEND_LIMIT', 429],
    ['AI_UNAVAILABLE', 503],
    ['AI_AUTH_FAILED', 502],
    ['AI_REQUEST_REFUSED', 502],
    ['AI_BAD_RESPONSE', 502],
  ] as const)('answers %s with %i and saves nothing', async (code, status) => {
    const fail = () => Promise.reject(new AiProviderError(code, 'Sorry.', { retryAfterMs: 1_500 }));
    ai = { name: 'mock', model: 'broken', generateBriefing: fail, generateRepurposeDrafts: fail };
    await start();
    const response = await send('POST', '/api/briefings/generate');
    expect(expectError(response, status)).toEqual({ code, message: 'Sorry.' });
    expect(response.headers['retry-after']).toBe('2');
    expect((await send('GET', '/api/briefings/latest')).json()).toEqual({ briefing: null });
    // And it can be tried again.
    expectError(await send('POST', '/api/briefings/generate'), status);
  });

  it.each([null, 0, -5_000])('sends no retry-after for a wait of %j', async (retryAfterMs) => {
    const limited = new AiProviderError('AI_RATE_LIMITED', 'Sorry.', { retryAfterMs });
    vi.spyOn(ai, 'generateBriefing').mockRejectedValue(limited);
    const response = await send('POST', '/api/briefings/generate');
    expect(expectError(response, 429).code).toBe('AI_RATE_LIMITED');
    expect(response.headers).not.toHaveProperty('retry-after');
  });

  it.each(['/api/briefings/generate', '/api/ai/repurpose'])(
    'refuses POST %s from another site',
    async (url) => {
      const spy = vi.spyOn(ai, 'generateBriefing');
      const response = await send('POST', url, {}, 'https://evil.example');
      expect(expectError(response, 403).code).toBe('ORIGIN_NOT_ALLOWED');
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('says who writes and whether there is a schedule', async () => {
    const { oauthEnabled: _oauth, ...rest } = capabilitiesSchema.parse(
      (await send('GET', '/api/config/capabilities')).json(),
    );
    expect(rest).toEqual({
      adapterMode: 'mock',
      aiProvider: 'mock',
      aiConfigured: false,
      briefingScheduleEnabled: true,
    });
  });
});

describe('the morning briefing', () => {
  const run = () => services.briefings.generateScheduledBriefing(USER);
  const at = (iso: string) => (now = new Date(iso));
  const stored = async () => (await services.briefings.listBriefings({ ...USER, limit: 50 })).items;

  it('is written once a day, also after restarts and next to others', async () => {
    const write = vi.spyOn(ai, 'generateBriefing');
    at('2026-02-20T07:59:59.000Z');
    expect(await run()).toBeNull();
    at('2026-02-20T08:00:00.000Z');
    expect(await run()).toMatchObject({ kind: 'scheduled_morning', briefingDate: '2026-02-20' });
    expect(await run()).toBeNull();
    await start();
    at('2026-02-20T23:59:59.000Z');
    expect(await run()).toBeNull();
    // Nothing was paid for in vain.
    expect(write).toHaveBeenCalledOnce();

    await generate();
    at('2026-02-21T08:30:00.000Z');
    await generate();
    expect(await run()).toMatchObject({ briefingDate: '2026-02-21' });
    expect((await stored()).map(({ kind }) => kind).filter((kind) => kind !== 'on_demand')).toHaveLength(2);
  });

  it('catches up later the same day', async () => {
    at('2026-02-20T15:00:00.000Z');
    expect(await run()).not.toBeNull();
  });

  it('belongs to the day it was started on, even if midnight passes meanwhile', async () => {
    const clock = vi.fn(() => now);
    await start({}, clock);
    const beforeMidnight = new Date('2026-12-23T23:59:59.999Z');
    clock.mockReset().mockImplementation(() => now).mockReturnValueOnce(beforeMidnight);
    at('2026-12-24T00:00:00.050Z');
    expect(await run()).toMatchObject({
      briefingDate: '2026-12-23',
      createdAt: beforeMidnight.toISOString(),
    });
    // The next day still gets its own.
    expect(await run()).toBeNull();
    at('2026-12-24T08:00:00.000Z');
    expect(await run()).toMatchObject({ briefingDate: '2026-12-24' });
    expect((await stored()).map(({ briefingDate }) => briefingDate)).toEqual(['2026-12-24', '2026-12-23']);
  });

  it('goes by the calendar of the chosen time zone', async () => {
    await start({ timeZone: 'Asia/Tokyo' });
    // 07:59 and 08:00 on the 21st in Tokyo.
    at('2026-02-20T22:59:00.000Z');
    expect(await run()).toBeNull();
    at('2026-02-20T23:00:00.000Z');
    expect(await run()).toMatchObject({ briefingDate: '2026-02-21' });
  });

  it('is not stored twice even if two are written at once', async () => {
    const briefing = await run();
    if (!briefing) throw new Error('Expected a briefing');
    const id = stableId('post', 'another');
    expect(await repositories.briefings.save({ ...briefing, id })).toBeNull();
    expect(await repositories.briefings.save({ ...briefing, id, briefingDate: '2026-02-22' })).not.toBeNull();
  });

  it('is tried again after a failure', async () => {
    const spy = vi.spyOn(ai, 'generateBriefing');
    spy.mockRejectedValueOnce(new AiProviderError('AI_UNAVAILABLE', 'Down'));
    await expect(run()).rejects.toThrow('Down');
    expect(await run()).not.toBeNull();
  });
});

describe('the limit of new briefings a day', () => {
  const usage = async () => (await services.usage.getUsage(USER)).manualBriefings;
  const refused = async () => {
    const error = expectError(await send('POST', '/api/briefings/generate'), 429);
    expect(error.code).toBe('QUOTA_EXCEEDED');
    return error.message;
  };
  const at = (iso: string) => (now = new Date(iso));
  beforeEach(() => start({}, undefined, {}));

  it('allows one besides the morning briefing, and the next one on the next day', async () => {
    const write = vi.spyOn(ai, 'generateBriefing');
    expect(await usage()).toEqual({ limit: 1, left: 1 });
    expect(await services.briefings.generateScheduledBriefing(USER)).not.toBeNull();
    expect(await usage()).toEqual({ limit: 1, left: 1 });
    await generate();
    expect(await usage()).toEqual({ limit: 1, left: 0 });
    expect(await refused()).toMatch(/one new briefing a day/);
    // Also after a restart, and without asking the AI.
    await start({}, undefined, {});
    await refused();
    expect(write).toHaveBeenCalledTimes(2);

    at('2026-02-21T00:00:00.000Z');
    await generate();
    await refused();
    // The morning briefing does not mind.
    at('2026-02-21T09:00:00.000Z');
    expect(await services.briefings.generateScheduledBriefing(USER)).not.toBeNull();
  });

  it('goes by the calendar of the chosen time zone', async () => {
    const tokyo = { timeZone: 'Asia/Tokyo' };
    await start(tokyo, undefined, {});
    // 23:59 on the 20th in Tokyo, then midnight.
    at('2026-02-20T14:59:59.000Z');
    await generate();
    await refused();
    at('2026-02-20T15:00:00.000Z');
    await generate();
    at('2026-02-21T00:00:00.000Z');
    await refused();
  });

  it('cannot be passed by two at once, in one process or in two', async () => {
    const statuses = await Promise.all(
      [1, 2, 3].map(async () => (await send('POST', '/api/briefings/generate')).statusCode),
    );
    expect(statuses.sort()).toEqual([201, 409, 409]);

    at('2026-02-22T12:00:00.000Z');
    // Each of these has its own idea of what is being written.
    const processes = [1, 2, 3].map(() =>
      createServices({ repositories, adapters: createAdapterRegistry(adapters), ai, now: () => now }),
    );
    const results = await Promise.allSettled(
      processes.map(({ briefings }) => briefings.generateBriefing(USER)),
    );
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected', 'rejected']);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    }
  });

  it('does not count one that failed', async () => {
    vi.spyOn(ai, 'generateBriefing').mockRejectedValueOnce(new AiProviderError('AI_UNAVAILABLE', 'Down'));
    expectError(await send('POST', '/api/briefings/generate'), 503);
    expect(await usage()).toEqual({ limit: 1, left: 1 });
    await generate();
    await refused();
  });

  it('can be raised, or set to none', async () => {
    await start({}, undefined, { manualBriefingsPerDay: 2 });
    await generate();
    await generate();
    expect(await refused()).toMatch(/2 new briefings a day/);
    // Lowered on the same day.
    await start({}, undefined, { manualBriefingsPerDay: 0 });
    expect(await usage()).toEqual({ limit: 0, left: 0 });
    await refused();
  });
});

describe('the scheduler', () => {
  const MINUTE = 60_000;
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });
  const pass = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * MINUTE);

  it('looks at once and then every minute, until it is stopped', async () => {
    const run = vi.fn(async () => null);
    const scheduler = startScheduler({ run, reportError: vi.fn() });
    expect(run).toHaveBeenCalledTimes(1);
    await pass(3);
    expect(run).toHaveBeenCalledTimes(4);
    scheduler.stop();
    await pass(10);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('never runs twice at once', async () => {
    const run = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 5.5 * MINUTE)));
    const scheduler = startScheduler({ run, reportError: vi.fn() });
    await pass(5);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('waits longer after each failure, and reports it', async () => {
    const run = vi.fn((): Promise<unknown> => Promise.reject(new Error('Down')));
    const reportError = vi.fn();
    const scheduler = startScheduler({ run, reportError });
    await pass(29);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(2);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(58);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(3);
    expect(run).toHaveBeenCalledTimes(3);
    expect(reportError).toHaveBeenCalledTimes(3);
    scheduler.stop();
  });

  it('does not take a briefing in progress for a failure', async () => {
    const run = vi.fn((): Promise<unknown> => Promise.reject(new ConflictError('Busy')));
    const reportError = vi.fn();
    const scheduler = startScheduler({ run, reportError });
    await pass(2);
    expect(run).toHaveBeenCalledTimes(3);
    expect(reportError).not.toHaveBeenCalled();
    scheduler.stop();
  });
});

describe('repurposing', () => {
  const video = {
    title: 'How I edit in half the time',
    contentOrTranscript: 'Today I show three shortcuts. The first one saves an hour. '.repeat(20),
    sourcePlatform: 'youtube',
    sourceUrl: 'https://youtu.be/abc',
    targetPlatforms: ['x', 'instagram', 'threads', 'facebook'],
  };
  const repurpose = (payload: object) => send('POST', '/api/ai/repurpose', payload);

  describe('up to the limit of drafts a month', () => {
    const left = async () => (await services.usage.getUsage(USER)).aiDrafts.left;
    const drafts = (count: number) => repurpose({ ...video, targetPlatforms: video.targetPlatforms.slice(0, count) });

    it('counts each draft, and refuses before asking the AI', async () => {
      const write = vi.spyOn(ai, 'generateRepurposeDrafts');
      await start({}, undefined, { aiDraftsPerMonth: 6 });
      expect((await drafts(4)).statusCode).toBe(200);
      expect(await left()).toBe(2);
      // All or nothing: three do not fit any more, but two do.
      const error = expectError(await drafts(3), 429);
      expect(error.code).toBe('QUOTA_EXCEEDED');
      expect(error.message).toMatch(/^Only 2 of your 6 .*2026-03-01/);
      expect((await drafts(2)).statusCode).toBe(200);
      expect(expectError(await drafts(1), 429).message).toMatch(/^None of your 6/);
      expect(write).toHaveBeenCalledTimes(2);

      now = new Date('2026-03-01T00:00:00.000Z');
      expect(await left()).toBe(6);
      expect((await drafts(4)).statusCode).toBe(200);
    });

    it('holds for requests at the same moment', async () => {
      await start({}, undefined, { aiDraftsPerMonth: 5 });
      const statuses = await Promise.all([2, 2, 2].map(async (count) => (await drafts(count)).statusCode));
      expect(statuses.sort()).toEqual([200, 200, 429]);
      expect(await left()).toBe(1);
    });

    it('does not count what failed or was not valid', async () => {
      vi.spyOn(ai, 'generateRepurposeDrafts').mockRejectedValueOnce(
        new AiProviderError('AI_BAD_RESPONSE', 'Cut off'),
      );
      expectError(await drafts(4), 502);
      expectError(await repurpose({ ...video, targetPlatforms: [] }), 400);
      expectError(await repurpose({ sourcePostId: stableId('post', 'none'), targetPlatforms: ['x'] }), 404);
      expect(await left()).toBe(DEFAULT_QUOTAS.aiDraftsPerMonth);
    });
  });

  it('turns a video into a draft for each platform, with its length', async () => {
    const response = await repurpose({ ...video, tone: 'Dry', callToAction: 'Subscribe!' });
    expect(response.statusCode).toBe(200);
    const { drafts } = repurposeResultSchema.parse(response.json());
    expect(drafts.map(({ platform, characterLimit }) => [platform, characterLimit])).toEqual([
      ['x', 280],
      ['instagram', 2_200],
      ['threads', 500],
      ['facebook', 63_206],
    ]);
    for (const draft of drafts) {
      expect(draft.withinPlatformLimit).toBe(true);
      expect(draft.text).toContain('https://youtu.be/abc');
      expect(draft.suggestedCta).toMatch(/^Subscribe!/);
    }
  });

  it('flags a draft that is too long instead of trusting the provider', async () => {
    ai = new MockAiProvider();
    vi.spyOn(ai, 'generateRepurposeDrafts').mockResolvedValue([
      { platform: 'x', hook: 'a', body: 'b'.repeat(280), hashtags: [], suggestedCta: '' },
    ]);
    await start();
    const { drafts } = repurposeResultSchema.parse(
      (await repurpose({ ...video, targetPlatforms: ['x'] })).json(),
    );
    expect(drafts[0]).toMatchObject({ characterCount: 283, withinPlatformLimit: false });
  });

  it('works from a stored post, with its numbers', async () => {
    const [post] = (await services.feed.listFeed({ ...USER, feedSourceTypes: ['owned'] })).items;
    if (!post) throw new Error('No post');
    const spy = vi.spyOn(ai, 'generateRepurposeDrafts');
    const response = await repurpose({ sourcePostId: post.id, targetPlatforms: ['threads'] });
    expect(response.statusCode).toBe(200);
    expect(spy.mock.calls[0]?.[0].source).toEqual({
      platform: post.platform,
      title: null,
      text: post.body,
      url: post.externalUrl,
      metrics: post.metrics,
    });
  });

  it("does not find unknown posts or other users' posts", async () => {
    const missing = { sourcePostId: stableId('post', 'missing'), targetPlatforms: ['x'] };
    expect(expectError(await repurpose(missing), 404).code).toBe('NOT_FOUND');
    const [post] = (await services.feed.listFeed(USER)).items;
    await expect(
      services.briefings.repurposeContent({
        userId: stableId('user', 'other'),
        sourcePostId: post?.id ?? '',
        targetPlatforms: ['x'],
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each<[string, object, RegExp]>([
    ['an oversized transcript', { contentOrTranscript: 'a'.repeat(40_001) }, /contentOrTranscript/],
    ['no platforms', { targetPlatforms: [] }, /targetPlatforms/],
    ['a platform that is not supported', { targetPlatforms: ['twitch'] }, /targetPlatforms/],
    ['no title', { title: undefined }, /title/],
    ['a script as the link', { sourceUrl: 'javascript:alert(1)' }, /sourceUrl/],
    ['both kinds of source', { sourcePostId: stableId('post', 'a') }, /Leave this out/],
  ])('answers 400 for %s without asking the provider', async (_name, change, message) => {
    const spy = vi.spyOn(ai, 'generateRepurposeDrafts');
    const error = expectError(await repurpose({ ...video, ...change }), 400);
    expect(error.message).toMatch(message);
    expect(error.message.length).toBeLessThan(500);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('with Anthropic', () => {
  const API_KEY = 'sk-ant-api03-SECRET';

  it('uses the configured model through the slow client, and never shows the key', async () => {
    const platforms = fakeHttp(() => ({ status: 500 }));
    const anthropic = fakeHttp(() => ({
      status: 401,
      body: { error: { message: `invalid x-api-key: ${API_KEY}` } },
    }));
    await app.close();
    app = await buildServer({
      services: createRuntime({
        config: readConfig({
          AI_PROVIDER: 'anthropic',
          ANTHROPIC_API_KEY: API_KEY,
          ANTHROPIC_MODEL: 'claude-test',
        }),
        repositories,
        http: platforms.http,
        aiHttp: anthropic.http,
      }),
      userId: SEED_USER_ID,
      allowedOrigins: [ORIGIN],
      log: { write: (line) => void (logged += line) },
    });
    const capabilities = await send('GET', '/api/config/capabilities');
    expect(capabilities.json()).toMatchObject({ aiProvider: 'anthropic', aiConfigured: true });

    const response = await send('POST', '/api/briefings/generate');
    expect(expectError(response, 502).code).toBe('AI_AUTH_FAILED');
    expect(anthropic.requests).toHaveLength(1);
    expect(anthropic.requests[0]?.params).toMatchObject({ model: 'claude-test', max_tokens: 4_096 });
    expect(platforms.requests).toHaveLength(0);
    expect(logged).toContain('AiProviderError');
    expect(`${capabilities.body}${response.body}${logged}`).not.toContain('SECRET');
  });
});
