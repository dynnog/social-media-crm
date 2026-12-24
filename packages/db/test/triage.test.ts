import { stableId, type Repositories, type UnifiedComment } from '@social-crm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createRepositories,
  openLocalDatabase,
  schema,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '../src/index.js';

const OTHER_USER = stableId('user', 'other');
const ALL = { userId: SEED_USER_ID, limit: 100, after: null };
const account = SEED_ACCOUNTS.instagramMain;
const postId = (key: string) => stableId('post', account.id, `${account.platformAccountId}_${key}`);
const owned = postId('owned_1');
const mention = postId('mention_1');
const watched = stableId('post', account.id, 'instagram_watchlist_1');

let connection: DatabaseConnection;
let repositories: Repositories;

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
  repositories = createRepositories(connection.db);
});
afterAll(() => connection.close());
beforeEach(async () => {
  await connection.db.delete(schema.unifiedComments);
  await connection.db.update(schema.unifiedPosts).set({ lastTriagedAt: null });
});

interface Entry {
  key: string;
  /** Minutes after noon. */
  at: number;
  isOwn?: boolean;
  parent?: string;
  handle?: string;
}
const comment = (post: string, { key, at, isOwn = false, parent, handle }: Entry): UnifiedComment => ({
  id: stableId('comment', post, key),
  postId: post,
  parentCommentId: parent ? stableId('comment', post, parent) : null,
  platform: 'instagram',
  platformCommentId: key,
  body: key,
  authorHandle: handle ?? (isOwn ? account.handle : 'fan'),
  authorDisplayName: 'Someone',
  isOwn,
  publishedAt: `2026-02-01T12:${String(at).padStart(2, '0')}:00.000Z`,
});
const store = (post: string, ...entries: Entry[]) =>
  repositories.comments.saveMany(SEED_USER_ID, entries.map((entry) => comment(post, entry)));
const find = async (id: string) => {
  const post = (await repositories.posts.listFeed(ALL)).find((candidate) => candidate.id === id);
  if (!post) throw new Error('No such post');
  return post;
};
const needingReply = async () =>
  (await repositories.posts.listFeed({ ...ALL, needsReply: true })).map((post) => post.id);

describe('unanswered comments', () => {
  it.each<[string, number, Entry[]]>([
    ['nothing', 0, []],
    ['only own comments', 0, [{ key: 'me', at: 1, isOwn: true }]],
    ['two comments', 2, [{ key: 'a', at: 1 }, { key: 'b', at: 2 }]],
    [
      'an answer to one of two comments',
      1,
      [{ key: 'a', at: 1 }, { key: 'b', at: 2 }, { key: 're', at: 3, isOwn: true, parent: 'a' }],
    ],
    [
      'a later reply to the post itself',
      0,
      [{ key: 'a', at: 1 }, { key: 'b', at: 2 }, { key: 'me', at: 3, isOwn: true }],
    ],
    [
      'a comment after the last reply to the post',
      1,
      [{ key: 'a', at: 1 }, { key: 'me', at: 2, isOwn: true }, { key: 'b', at: 3 }],
    ],
    [
      'a question back in an answered thread',
      1,
      [
        { key: 'a', at: 1 },
        { key: 're', at: 2, isOwn: true, parent: 'a' },
        { key: 'back', at: 3, parent: 're' },
      ],
    ],
    [
      'a flat thread, answered up to its last comment',
      0,
      [
        { key: 'a', at: 1 },
        { key: 'b', at: 2, parent: 'a' },
        { key: 're', at: 3, isOwn: true, parent: 'a' },
      ],
    ],
    [
      'a flat thread with a comment after the answer',
      1,
      [
        { key: 'a', at: 1 },
        { key: 're', at: 2, isOwn: true, parent: 'a' },
        { key: 'b', at: 3, parent: 'a' },
      ],
    ],
    [
      "someone else's answer",
      2,
      [{ key: 'a', at: 1 }, { key: 'b', at: 2, parent: 'a' }],
    ],
  ])('with %s: %i', async (_name, expected, entries) => {
    await store(owned, ...entries);
    expect((await find(owned)).unansweredCount).toBe(expected);
    expect((await repositories.posts.countUnanswered(SEED_USER_ID, [owned])).get(owned) ?? 0).toBe(expected);
    expect(await needingReply()).toEqual(expected > 0 ? [owned] : []);
  });

  it('counts on owned posts and mentions, but never on the watchlist', async () => {
    for (const id of [owned, mention, watched]) await store(id, { key: 'a', at: 1 });
    expect((await needingReply()).sort()).toEqual([owned, mention].sort());
    expect((await find(watched)).unansweredCount).toBe(0);
    const count = (filter: object) =>
      repositories.posts.countNeedingReply({ userId: SEED_USER_ID, ...filter });
    expect(await count({})).toBe(2);
    expect(await count({ feedSourceTypes: ['mention'] })).toBe(1);
    expect(await count({ feedSourceTypes: ['watchlist'] })).toBe(0);
    expect(await count({ platforms: ['x'] })).toBe(0);
    expect(await count({ userId: OTHER_USER })).toBe(0);
  });

  it('lists the waiting ones of all posts or of one, newest first', async () => {
    await store(owned, { key: 'a', at: 1 }, { key: 'b', at: 2 }, { key: 'c', at: 3 });
    await store(owned, { key: 'answer', at: 4, isOwn: true, parent: 'b' });
    await store(mention, { key: 'd', at: 5 });
    await store(watched, { key: 'e', at: 6 });
    const list = async (limit: number, post?: string) => {
      const { total, newest } = await repositories.posts.listUnanswered(SEED_USER_ID, limit, post);
      return [total, newest.map(({ comment: { body } }) => body)];
    };
    expect(await list(10)).toEqual([3, ['d', 'c', 'a']]);
    expect(await list(10, owned)).toEqual([2, ['c', 'a']]);
    expect(await list(1, owned)).toEqual([2, ['c']]);
    expect(await list(10, watched)).toEqual([0, []]);
    expect((await repositories.posts.listUnanswered(OTHER_USER, 10, owned)).total).toBe(0);
  });

  it('combines with the other filters and the cursor', async () => {
    for (const id of [owned, mention]) await store(id, { key: 'a', at: 1 });
    const list = async (query: object) =>
      (await repositories.posts.listFeed({ ...ALL, needsReply: true, ...query })).map(({ id }) => id);
    expect(await list({ feedSourceTypes: ['owned'] })).toEqual([owned]);
    expect(await list({ connectedAccountIds: [SEED_ACCOUNTS.xMain.id] })).toEqual([]);
    const [first] = await repositories.posts.listFeed({ ...ALL, needsReply: true, limit: 1 });
    if (!first) throw new Error('No post');
    const rest = await list({ after: { timestamp: first.publishedAt, id: first.id } });
    expect([first.id, ...rest].sort()).toEqual([owned, mention].sort());
  });
});

describe('marking a post as handled', () => {
  it('clears it until another comment is stored, even one written earlier', async () => {
    await store(owned, { key: 'a', at: 10 });
    const post = await repositories.posts.markTriaged(SEED_USER_ID, owned);
    expect(post).toMatchObject({ id: owned, unansweredCount: 0, commentCount: 1 });
    expect(post?.lastTriagedAt).not.toBeNull();
    expect(await needingReply()).toEqual([]);

    // Fetching the same comment again is not news.
    await store(owned, { key: 'a', at: 10 });
    expect(await needingReply()).toEqual([]);

    await store(owned, { key: 'late', at: 5 });
    expect(await needingReply()).toEqual([owned]);
    expect((await find(owned)).unansweredCount).toBe(1);
  });

  it('survives a sync of the post, and leaves other posts alone', async () => {
    for (const id of [owned, mention]) await store(id, { key: 'a', at: 1 });
    await repositories.posts.markTriaged(SEED_USER_ID, owned);
    const post = await repositories.posts.find(SEED_USER_ID, owned);
    if (!post) throw new Error('No post');
    await repositories.posts.saveMany(SEED_USER_ID, [post]);
    expect(await needingReply()).toEqual([mention]);
  });

  it("does nothing to another user's post", async () => {
    await store(owned, { key: 'a', at: 1 });
    expect(await repositories.posts.markTriaged(OTHER_USER, owned)).toBeNull();
    expect(await needingReply()).toEqual([owned]);
  });
});

it('names the contacts in a thread with a single extra query, whatever its length', async () => {
  const handles = ['maya.makes', 'fan', 'northlight.studio', 'maya.makes'];
  await store(owned, ...handles.map((handle, at) => ({ key: `c${at}`, at, handle })));
  let queries = 0;
  const counting = new Proxy(connection.db, {
    get(target, name, receiver) {
      if (name === 'select') queries += 1;
      return Reflect.get(target, name, receiver) as unknown;
    },
  });
  const { comments } = createRepositories(counting);
  const list = async (limit: number) => {
    queries = 0;
    const thread = await comments.listForPost({ ...ALL, limit, postId: owned });
    return { names: thread.map(({ contact }) => contact?.displayName ?? null), queries };
  };
  const whole = await list(100);
  expect(whole.names).toEqual(['Maya Okafor', null, 'Northlight Studio', 'Maya Okafor']);
  expect((await list(1)).queries).toBe(whole.queries);
  expect(whole.queries).toBe(2);
});

it('does not take a withheld handle for a contact of that name', async () => {
  await repositories.contacts.create({
    userId: SEED_USER_ID,
    displayName: 'Really called that',
    notes: '',
    tags: [],
    handles: [{ platform: 'instagram', handle: 'unknown' }],
    pipelineTrack: null,
    pipelineStage: null,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
  });
  await store(owned, { key: 'a', at: 1, handle: 'unknown' });
  const [stored] = await repositories.comments.listForPost({ ...ALL, postId: owned });
  expect(stored?.contact).toBeNull();
});
