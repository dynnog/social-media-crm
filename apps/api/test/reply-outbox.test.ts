import {
  AuthExpiredError,
  ConflictError,
  createAdapterRegistry,
  HttpNetworkError,
  LiveMetaAdapter,
  MockMetaAdapter,
  MockXAdapter,
  RateLimitError,
  ReplyOutcomeUnknownError,
  type Repositories,
  type UnifiedPost,
} from '@social-crm/core';
import {
  createRepositories,
  openLocalDatabase,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fakeHttp, type FakeReply } from '../../../packages/core/test/support/fake-http.js';
import { createServices, type Services } from '../src/index.js';
import { buildServer } from '../src/server.js';

const account = SEED_ACCOUNTS.xMain;
let connection: DatabaseConnection;
let repositories: Repositories;
let x: MockXAdapter;
let publish: MockInstance<MockXAdapter['postReply']>;
let post: UnifiedPost;

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
});
afterAll(() => connection.close());

beforeEach(async () => {
  repositories = createRepositories(connection.db);
  x = new MockXAdapter({ now: () => new Date() });
  publish = vi.spyOn(x, 'postReply');
  await repositories.accounts.setStatus(SEED_USER_ID, account.id, 'active');
  const { items } = await start().feed.listFeed({
    userId: SEED_USER_ID,
    connectedAccountIds: [account.id],
    feedSourceTypes: ['owned'],
  });
  const first = items[0];
  if (!first) throw new Error('No post');
  post = first;
});

/** A new instance has no memory of earlier calls, like a restarted process. */
const start = (): Services =>
  createServices({ repositories, adapters: createAdapterRegistry([new MockMetaAdapter(), x]) });

let keys = 0;
const newKey = () => `key-${(keys += 1)}`;
const request = (idempotencyKey: string | undefined, body = `Reply ${idempotencyKey}`) => ({
  userId: SEED_USER_ID,
  connectedAccountId: account.id,
  postId: post.id,
  body,
  idempotencyKey,
});
const storedReplies = async (body: string) => {
  const { items } = await start().comments.listComments({
    userId: SEED_USER_ID,
    postId: post.id,
    limit: 100,
  });
  return items.filter((comment) => comment.body === body);
};
const statusOf = async (key: string) =>
  (await repositories.outbox.find(SEED_USER_ID, key))?.status;
const databaseDown = new Error('database is down');

describe('replying with an idempotency key', () => {
  it('returns the same reply for a repeated key, also after a restart', async () => {
    const key = newKey();
    const services = start();
    const first = await services.comments.replyToPost(request(key));
    expect(await services.comments.replyToPost(request(key))).toEqual(first);
    expect(await start().comments.replyToPost(request(key))).toEqual(first);
    expect(publish).toHaveBeenCalledOnce();
    expect(await storedReplies(first.body)).toEqual([{ ...first, contact: null }]);
    expect(await statusOf(key)).toBe('completed');
  });

  it('treats different keys, and calls without one, as separate replies', async () => {
    const { comments } = start();
    await comments.replyToPost(request(newKey(), 'Same text'));
    await comments.replyToPost(request(newKey(), 'Same text'));
    await comments.replyToPost(request(undefined, 'Same text'));
    expect(publish).toHaveBeenCalledTimes(3);
    expect(await storedReplies('Same text')).toHaveLength(3);
  });

  it('publishes once when the same reply is sent many times at once', async () => {
    const key = newKey();
    const { comments } = start();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => comments.replyToPost(request(key))),
    );
    expect(publish).toHaveBeenCalledOnce();
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toBeInstanceOf(ReplyOutcomeUnknownError);
      }
    }
    expect(await storedReplies(request(key).body)).toHaveLength(1);
  });

  it('rejects a key reused for a different reply', async () => {
    const key = newKey();
    const { comments } = start();
    await comments.replyToPost(request(key));
    await expect(comments.replyToPost(request(key, 'Other text'))).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(publish).toHaveBeenCalledOnce();
  });
});

describe('when saving fails after the platform published the reply', () => {
  it.each([
    ['the comment could not be stored', 'sent_upstream', () => vi.spyOn(repositories.comments, 'saveMany')],
    ['completion could not be recorded', 'sent_upstream', () => vi.spyOn(repositories.outbox, 'markCompleted')],
  ] as const)('recovers if %s, even after a restart', async (_name, status, spy) => {
    const key = newKey();
    const failing = spy();
    failing.mockRejectedValueOnce(databaseDown);
    await expect(start().comments.replyToPost(request(key))).rejects.toThrow('database is down');
    expect(await statusOf(key)).toBe(status);

    const recovered = await start().comments.replyToPost(request(key));
    expect(publish).toHaveBeenCalledOnce();
    expect(await storedReplies(recovered.body)).toEqual([{ ...recovered, contact: null }]);
    expect(await statusOf(key)).toBe('completed');
  });

  it('recovers if not even the platform id could be recorded', async () => {
    const key = newKey();
    vi.spyOn(repositories.outbox, 'markSent').mockRejectedValueOnce(databaseDown);
    const services = start();
    await expect(services.comments.replyToPost(request(key))).rejects.toThrow('database is down');
    expect(await statusOf(key)).toBe('pending');

    const recovered = await services.comments.replyToPost(request(key));
    expect(publish).toHaveBeenCalledOnce();
    expect(await storedReplies(recovered.body)).toEqual([{ ...recovered, contact: null }]);
  });

  it('refuses to guess if the process also restarted before recording anything', async () => {
    const key = newKey();
    vi.spyOn(repositories.outbox, 'markSent').mockRejectedValueOnce(databaseDown);
    await expect(start().comments.replyToPost(request(key))).rejects.toThrow('database is down');

    const retry = start().comments.replyToPost(request(key));
    await expect(retry).rejects.toBeInstanceOf(ReplyOutcomeUnknownError);
    await expect(retry).rejects.toMatchObject({ externalUrl: post.externalUrl });
    expect(publish).toHaveBeenCalledOnce();
  });
});

describe('when the platform does not confirm', () => {
  it.each([
    ['times out', () => new ReplyOutcomeUnknownError(post)],
    ['fails unexpectedly', () => new Error('socket hang up')],
  ])('never sends again if it %s', async (_name, makeError) => {
    const key = newKey();
    publish.mockRejectedValueOnce(makeError());
    for (const services of [start(), start()]) {
      await expect(services.comments.replyToPost(request(key))).rejects.toBeInstanceOf(
        ReplyOutcomeUnknownError,
      );
    }
    expect(publish).toHaveBeenCalledOnce();
    expect(await statusOf(key)).toBe('pending');
  });

  it('allows a retry after a definite refusal', async () => {
    const key = newKey();
    publish.mockRejectedValueOnce(new RateLimitError('x', 1_000));
    const { comments } = start();
    await expect(comments.replyToPost(request(key))).rejects.toBeInstanceOf(RateLimitError);
    expect(await statusOf(key)).toBe('failed');
    const reply = await comments.replyToPost(request(key));
    expect(publish).toHaveBeenCalledTimes(2);
    expect(await storedReplies(reply.body)).toHaveLength(1);
  });

  it('marks the account for reconnection when access has ended', async () => {
    publish.mockRejectedValueOnce(new AuthExpiredError('x', account.id));
    await expect(start().comments.replyToPost(request(newKey()))).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
    expect((await repositories.accounts.find(SEED_USER_ID, account.id))?.status).toBe('expired');
  });
});

describe('when Threads does not confirm, then refuses the repeated publish step', () => {
  it.each([
    ['400', { status: 400, body: { error: { code: 100, message: 'No' } } }],
    ['401', { status: 401 }],
    ['429', { status: 429 }],
  ] satisfies [string, FakeReply][])('never prepares a second reply after a %s', async (_name, refusal) => {
    const threads = SEED_ACCOUNTS.threads;
    let publishes = 0;
    const { http, requests } = fakeHttp(({ path }) => {
      if (path.endsWith('/me/threads')) return { body: { id: 'container' } };
      if (!path.endsWith('/threads_publish')) return { body: { status: 'FINISHED' } };
      publishes += 1;
      if (publishes === 1) throw new HttpNetworkError('graph.threads.com');
      return refusal;
    });
    const live = new LiveMetaAdapter({ http, accessTokenFor: async () => 'token' });
    const services = createServices({ repositories, adapters: createAdapterRegistry([live, x]) });
    const { items } = await services.feed.listFeed({
      userId: SEED_USER_ID,
      connectedAccountIds: [threads.id],
      feedSourceTypes: ['owned'],
    });
    const app = await buildServer({ services, userId: SEED_USER_ID, allowedOrigins: [] });
    const key = newKey();
    for (const _attempt of [1, 2]) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/posts/${items[0]?.id}/replies`,
        headers: { 'idempotency-key': key },
        payload: { connectedAccountId: threads.id, body: 'Hi' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: { code: 'REPLY_OUTCOME_UNKNOWN', externalUrl: items[0]?.externalUrl },
      });
      expect(await statusOf(key)).toBe('pending');
    }
    await app.close();
    expect(requests.filter(({ path }) => path.endsWith('/me/threads'))).toHaveLength(1);
    expect(publishes).toBe(2);
  });
});
