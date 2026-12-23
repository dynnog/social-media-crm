import {
  ConflictError,
  createAdapterRegistry,
  InvalidCursorError,
  MockMetaAdapter,
  MockXAdapter,
  NotFoundError,
  PlatformMismatchError,
  ReplyNotSupportedError,
  stableId,
  ValidationError,
  type FeedSourceType,
  type ListFeedInput,
  type UnifiedPost,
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
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createServices, type Services } from '../src/index.js';

const OTHER_USER_ID = stableId('user', 'other');
const OTHER_ACCOUNT_ID = stableId('account', 'x', 'other');
const MISSING_ID = stableId('post', 'missing');

let connection: DatabaseConnection;
let services: Services;
let metaReply: MockInstance<MockMetaAdapter['postReply']>;
let xReply: MockInstance<MockXAdapter['postReply']>;

beforeAll(async () => {
  connection = await openLocalDatabase();
  const { db } = connection;
  await seedDatabase(db);
  await db
    .insert(schema.users)
    .values({ id: OTHER_USER_ID, email: 'other@example.com', displayName: 'Other' });
  await db.insert(schema.connectedAccounts).values({
    id: OTHER_ACCOUNT_ID,
    userId: OTHER_USER_ID,
    platform: 'x',
    platformAccountId: 'other',
    handle: 'other',
    displayName: 'Other',
  });
});
afterAll(() => connection.close());

beforeEach(() => {
  const meta = new MockMetaAdapter();
  const x = new MockXAdapter();
  metaReply = vi.spyOn(meta, 'postReply');
  xReply = vi.spyOn(x, 'postReply');
  services = createServices({
    repositories: createRepositories(connection.db),
    adapters: createAdapterRegistry([meta, x]),
  });
});

async function listAll(input: Omit<ListFeedInput, 'cursor'>): Promise<UnifiedPost[]> {
  const posts: UnifiedPost[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<Services['feed']['listFeed']>> = await services.feed.listFeed({
      ...input,
      cursor,
    });
    posts.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return posts;
}

async function findPost(
  connectedAccountId: string,
  feedSourceType: FeedSourceType,
): Promise<UnifiedPost> {
  const { items } = await services.feed.listFeed({
    userId: SEED_USER_ID,
    connectedAccountIds: [connectedAccountId],
    feedSourceTypes: [feedSourceType],
  });
  const post = items[0];
  if (!post) throw new Error(`No ${feedSourceType} post for ${connectedAccountId}`);
  return post;
}

it('AccountService lists only the user\'s own accounts', async () => {
  const mine = await services.accounts.listAccounts({ userId: SEED_USER_ID });
  expect(mine).toHaveLength(Object.keys(SEED_ACCOUNTS).length);
  expect(mine).toEqual(
    expect.arrayContaining(
      Object.values(SEED_ACCOUNTS).map((account) => ({ ...account, lastSync: null })),
    ),
  );
  const theirs = await services.accounts.listAccounts({ userId: OTHER_USER_ID });
  expect(theirs.map((account) => account.id)).toEqual([OTHER_ACCOUNT_ID]);
});

describe('FeedService', () => {
  it('merges every platform, ordered by time then id, both descending', async () => {
    const posts = await listAll({ userId: SEED_USER_ID, limit: 100 });
    expect(new Set(posts.map((post) => post.platform))).toEqual(
      new Set(['instagram', 'facebook', 'threads', 'x']),
    );
    const keys = posts.map((post) => `${post.publishedAt}_${post.id}`);
    expect(keys).toEqual([...keys].sort().reverse());
    // Without shared timestamps this would not test tie-breaking.
    expect(new Set(posts.map((post) => post.publishedAt)).size).toBeLessThan(posts.length);
  });

  it.each([1, 2, 3, 7])('pages through ties without gaps or repeats, limit %i', async (limit) => {
    const expected = await listAll({ userId: SEED_USER_ID, limit: 100 });
    const paged = await listAll({ userId: SEED_USER_ID, limit });
    expect(paged.map((post) => post.id)).toEqual(expected.map((post) => post.id));
  });

  it('returns an empty page when nothing matches', async () => {
    expect(
      await services.feed.listFeed({ userId: SEED_USER_ID, platforms: ['youtube'] }),
    ).toEqual({ items: [], nextCursor: null, needsReplyCount: 0 });
  });

  it.each(['garbage', '2026-01-01T00:00:00.000Z_nope'])(
    'rejects the invalid cursor %j',
    async (cursor) => {
      await expect(
        services.feed.listFeed({ userId: SEED_USER_ID, cursor }),
      ).rejects.toBeInstanceOf(InvalidCursorError);
    },
  );

  it('rejects invalid input with a typed error', async () => {
    await expect(
      services.feed.listFeed({ userId: SEED_USER_ID, limit: 0 }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('separates two accounts on the same platform', async () => {
    const { instagramMain, instagramStudio } = SEED_ACCOUNTS;
    const both = await listAll({ userId: SEED_USER_ID, platforms: ['instagram'] });
    const main = await listAll({
      userId: SEED_USER_ID,
      connectedAccountIds: [instagramMain.id],
    });
    expect(main.length).toBeGreaterThan(0);
    expect(main.every((post) => post.connectedAccountId === instagramMain.id)).toBe(true);
    expect(new Set(both.map((post) => post.connectedAccountId))).toEqual(
      new Set([instagramMain.id, instagramStudio.id]),
    );
  });

  it("never returns another user's posts, even when asked for their account", async () => {
    expect(await listAll({ userId: OTHER_USER_ID })).toEqual([]);
    expect(
      await listAll({ userId: OTHER_USER_ID, connectedAccountIds: [SEED_ACCOUNTS.xMain.id] }),
    ).toEqual([]);
  });
});

describe('CommentService', () => {
  it('lists a stored thread oldest first, across pages', async () => {
    const post = await findPost(SEED_ACCOUNTS.instagramMain.id, 'owned');
    const input = { userId: SEED_USER_ID, postId: post.id };
    const all = await services.comments.listComments(input);
    const first = await services.comments.listComments({ ...input, limit: 2 });
    const rest = await services.comments.listComments({ ...input, cursor: first.nextCursor });

    expect(all.items).toHaveLength(4);
    expect(all.items[1]?.parentCommentId).toBe(all.items[0]?.id);
    expect([...first.items, ...rest.items]).toEqual(all.items);
  });

  it.each([
    ['instagramMain', 'owned'],
    ['instagramStudio', 'mention'],
    ['threads', 'owned'],
    ['xMain', 'mention'],
    ['xBuilds', 'owned'],
  ] as const)('sends and stores a reply from %s to a %s post', async (key, source) => {
    const account = SEED_ACCOUNTS[key];
    const post = await findPost(account.id, source);
    const reply = await services.comments.replyToPost({
      userId: SEED_USER_ID,
      connectedAccountId: account.id,
      postId: post.id,
      body: 'Thanks!',
    });

    const [used, unused] = account.platform === 'x' ? [xReply, metaReply] : [metaReply, xReply];
    expect(used).toHaveBeenCalledOnce();
    expect(used.mock.calls[0]?.[0]).toEqual(account);
    expect(unused).not.toHaveBeenCalled();
    const { items } = await services.comments.listComments({
      userId: SEED_USER_ID,
      postId: post.id,
      limit: 100,
    });
    expect(items).toContainEqual({ ...reply, contact: null });
  });

  it('replies to a comment, but not to one from another post', async () => {
    const account = SEED_ACCOUNTS.xMain;
    const post = await findPost(account.id, 'owned');
    const other = await findPost(account.id, 'mention');
    const { items } = await services.comments.listComments({
      userId: SEED_USER_ID,
      postId: post.id,
    });
    const parentCommentId = items[0]?.id;
    expect(parentCommentId).toBeDefined();
    const input = {
      userId: SEED_USER_ID,
      connectedAccountId: account.id,
      parentCommentId,
      body: 'Good question',
    };

    const reply = await services.comments.replyToPost({ ...input, postId: post.id });
    expect(reply.parentCommentId).toBe(parentCommentId);
    await expect(
      services.comments.replyToPost({ ...input, postId: other.id }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects an account from another platform before contacting any platform', async () => {
    const post = await findPost(SEED_ACCOUNTS.instagramMain.id, 'owned');
    await expect(
      services.comments.replyToPost({
        userId: SEED_USER_ID,
        connectedAccountId: SEED_ACCOUNTS.xMain.id,
        postId: post.id,
        body: 'Hi',
      }),
    ).rejects.toBeInstanceOf(PlatformMismatchError);
    expect(metaReply).not.toHaveBeenCalled();
    expect(xReply).not.toHaveBeenCalled();
  });

  it.each([
    'instagramMain',
    'xMain',
  ] as const)('rejects a link-only post on %s before contacting the platform', async (key) => {
    const account = SEED_ACCOUNTS[key];
    const post = await findPost(account.id, 'watchlist');
    const attempt = services.comments.replyToPost({
      userId: SEED_USER_ID,
      connectedAccountId: account.id,
      postId: post.id,
      body: 'Hi',
    });
    await expect(attempt).rejects.toBeInstanceOf(ReplyNotSupportedError);
    await expect(attempt).rejects.toMatchObject({ externalUrl: post.externalUrl });
    expect(metaReply).not.toHaveBeenCalled();
    expect(xReply).not.toHaveBeenCalled();
  });

  it("hides other users' posts and accounts", async () => {
    const post = await findPost(SEED_ACCOUNTS.xMain.id, 'owned');
    const body = 'Hi';
    await expect(
      services.comments.listComments({ userId: OTHER_USER_ID, postId: post.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'post' });
    await expect(
      services.comments.replyToPost({
        userId: OTHER_USER_ID,
        connectedAccountId: OTHER_ACCOUNT_ID,
        postId: post.id,
        body,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'post' });
    await expect(
      services.comments.replyToPost({
        userId: SEED_USER_ID,
        connectedAccountId: OTHER_ACCOUNT_ID,
        postId: post.id,
        body,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'account' });
    expect(xReply).not.toHaveBeenCalled();
  });

  it('rejects blank replies and unknown posts', async () => {
    const base = { userId: SEED_USER_ID, connectedAccountId: SEED_ACCOUNTS.xMain.id };
    await expect(
      services.comments.replyToPost({ ...base, postId: MISSING_ID, body: '  ' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      services.comments.replyToPost({ ...base, postId: MISSING_ID, body: 'Hi' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('CrmService', () => {
  it('identifies the contact behind a post author', async () => {
    const mention = await findPost(SEED_ACCOUNTS.xMain.id, 'mention');
    const contact = await services.crm.findContactByHandle({
      userId: SEED_USER_ID,
      platform: mention.platform,
      handle: mention.authorHandle,
    });
    expect(contact?.displayName).toBe('Maya Okafor');
    expect(contact?.handles).toHaveLength(3);
  });

  it('creates, normalizes, reads back and lists contacts', async () => {
    const created = await services.crm.createContact({
      userId: OTHER_USER_ID,
      displayName: 'New Person',
      handles: [{ platform: 'x', handle: '@NewPerson' }],
    });
    expect(created).toMatchObject({
      notes: '',
      tags: [],
      handles: [{ platform: 'x', handle: 'newperson' }],
    });
    const { id: contactId } = created;
    expect(await services.crm.getContact({ userId: OTHER_USER_ID, contactId })).toEqual({
      ...created,
      recentPosts: [],
    });
    expect(await services.crm.listContacts({ userId: OTHER_USER_ID })).toEqual({
      items: [created],
      nextCursor: null,
      tags: [],
    });
    await expect(
      services.crm.getContact({ userId: SEED_USER_ID, contactId }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('allows one contact per handle for each user, and leaves nothing behind on conflict', async () => {
    const maya = { displayName: 'Maya', handles: [{ platform: 'x' as const, handle: 'mayamakes' }] };
    const before = await services.crm.listContacts({ userId: SEED_USER_ID });
    await expect(
      services.crm.createContact({ userId: SEED_USER_ID, ...maya }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await services.crm.listContacts({ userId: SEED_USER_ID })).toEqual(before);

    await expect(
      services.crm.createContact({ userId: OTHER_USER_ID, ...maya }),
    ).resolves.toMatchObject({ displayName: 'Maya' });
  });

  it('pages through contacts created at the same instant', async () => {
    const first = await services.crm.listContacts({ userId: SEED_USER_ID, limit: 1 });
    const second = await services.crm.listContacts({
      userId: SEED_USER_ID,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect(second.nextCursor).toBeNull();
  });
});
