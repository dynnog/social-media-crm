import { NOT_IN_PIPELINE, stableId, type Repositories, type UnifiedPost } from '@social-crm/core';

export const NOW = '2026-06-01T12:00:00.000Z';
export const LATER = '2026-06-01T12:10:00.000Z';
export const CREDENTIALS = {
  encryptedAccessToken: 'v1.a',
  encryptedRefreshToken: 'v1.b',
  tokenExpiresAt: null,
};
export const NO_PLAN = { ...NOT_IN_PIPELINE, nextFollowUpAt: null, nextFollowUpNote: null };

/** One of everything that a user can have. The names are the same for each, as in real life. */
export async function fillFor(repositories: Repositories, authUserId: string) {
  const { accounts, billing, briefings, comments, contacts, mcpTokens, oauthStates } = repositories;
  const { outbox, posts, syncStates, usage, users } = repositories;
  const user = await users.provision(authUserId, LATER);
  const userId = user.id;
  const accountId = stableId('account', 'x', authUserId);
  await accounts.connect(
    { id: accountId, userId, platform: 'x', platformAccountId: authUserId, handle: 'me', displayName: 'Me' },
    CREDENTIALS,
  );
  const post: UnifiedPost = {
    id: stableId('post', accountId, '1'),
    connectedAccountId: accountId,
    platform: 'x',
    platformPostId: '1',
    feedSourceType: 'owned',
    replyCapability: 'inline_api',
    externalUrl: 'https://x.com/me/status/1',
    mediaType: 'text',
    mediaUrls: [],
    title: null,
    body: 'Hello',
    authorHandle: 'me',
    authorDisplayName: 'Me',
    publishedAt: NOW,
  };
  await posts.saveMany(userId, [post]);
  const comment = {
    id: stableId('comment', post.id, 'c'),
    postId: post.id,
    parentCommentId: null,
    platform: 'x' as const,
    platformCommentId: 'c',
    body: 'Nice',
    authorHandle: 'fan',
    authorDisplayName: 'Fan',
    isOwn: false,
    publishedAt: NOW,
  };
  await comments.saveMany(userId, [comment]);
  await posts.saveMetrics(userId, [
    {
      id: stableId('metric', post.id, NOW),
      connectedAccountId: accountId,
      postId: post.id,
      capturedAt: NOW,
      likes: 1,
      comments: 1,
      shares: 0,
      views: null,
      followers: null,
    },
  ]);
  const contact = await contacts.create({
    userId,
    displayName: 'Fan',
    notes: `Notes of ${authUserId}`,
    tags: ['watchlist'],
    // "me" is also the author of the post.
    handles: [
      { platform: 'x', handle: 'fan' },
      { platform: 'x', handle: 'me' },
    ],
    ...NO_PLAN,
  });
  const request = { connectedAccountId: accountId, postId: post.id, parentCommentId: null, body: 'Hi' };
  const attemptId = await outbox.claim(userId, 'key', request);
  await syncStates.save(userId, accountId, {
    newestPostIds: { owned: '1' },
    at: NOW,
    status: 'ok',
    errorCode: null,
  });
  const spending = { userId, meter: 'x_spend', accountId, period: '2026-06' } as const;
  await usage.reserve(spending, { wanted: 3, minimum: 1, cap: 10 });
  await briefings.save({
    id: stableId('comment', authUserId, 'briefing'),
    userId,
    kind: 'on_demand',
    briefingDate: '2026-06-01',
    provider: 'mock',
    model: 'mock',
    content: { summary: 'Fine', priorityActions: [], relationshipNudges: [], performanceHighlights: [] },
    context: {
      lastSyncedAt: null,
      accountCount: 1,
      unanswered: { commentCount: 0, postCount: 0, comments: [] },
      followUps: { dueCount: 0, due: [] },
      stalled: [],
      outOfTouch: [],
      pipeline: [],
      performance: [],
    },
    createdAt: NOW,
  });
  const tokenHash = `hash-${authUserId}`;
  const token = await mcpTokens.create({ userId, label: 'Claude', prefix: 'ucrm_mcp_abcd', tokenHash }, 5);
  await billing.handleEvent(
    { id: `evt_${authUserId}`, type: 'customer.subscription.created' },
    {
      userId,
      customerId: `cus_${authUserId}`,
      observedAt: NOW,
      subscription: {
        id: `sub_${authUserId}`,
        status: 'active',
        plan: 'creator',
        interval: 'month',
        addOns: { x_pack: 1, extra_whatsapp: 0 },
        currentPeriodEnd: LATER,
        cancelsAt: null,
      },
    },
  );
  const stateHash = `state-${authUserId}`;
  await oauthStates.save(
    { stateHash, userId, provider: 'x', encryptedCodeVerifier: 'v1.c', expiresAt: LATER },
    NOW,
  );
  if (!attemptId || !token) throw new Error('Something was not saved');
  return { userId, accountId, post, comment, contact, attemptId, spending, token, tokenHash, stateHash };
}
export type Filled = Awaited<ReturnType<typeof fillFor>>;

/** Everything that somebody can see of `target` when acting as `userId`, by its ids. */
export async function readAs(repositories: Repositories, userId: string, target: Filled) {
  const { accounts, billing, briefings, comments, contacts, mcpTokens } = repositories;
  const { outbox, posts, syncStates, usage } = repositories;
  const all = { userId, after: null, limit: 100 };
  const { accountId, post, contact } = target;
  const search = 'fan';
  return {
    accounts: await accounts.list(userId),
    account: await accounts.find(userId, accountId),
    accountIds: await accounts.listOldestFirst(userId),
    credentials: await accounts.findCredentials(userId, accountId),
    syncState: await syncStates.find(userId, accountId),
    post: await posts.find(userId, post.id),
    feedPost: await posts.findFeedPost(userId, post.id),
    feed: await posts.listFeed(all),
    accountFeed: await posts.listFeed({ ...all, connectedAccountIds: [accountId] }),
    contactFeed: await posts.listFeed({ ...all, contactId: contact.id }),
    needingReply: await posts.countNeedingReply({ userId }),
    unanswered: [...(await posts.countUnanswered(userId, [post.id]))],
    unansweredList: (await posts.listUnanswered(userId, 10, post.id)).newest,
    commentCounts: [...(await posts.latestCommentCounts(userId, [post.id]))],
    outdated: await posts.listOutdated({
      userId,
      accountId,
      publishedSince: '2026-01-01T00:00:00.000Z',
      countedBefore: '2027-01-01T00:00:00.000Z',
      limit: 10,
    }),
    comment: await comments.find(userId, target.comment.id),
    thread: await comments.listForPost({ ...all, postId: post.id }),
    contact: await contacts.find(userId, contact.id),
    contactByHandle: await contacts.findByHandle(userId, { platform: 'x', handle: 'fan' }),
    contacts: await contacts.list({ ...all, search }),
    contactCount: await contacts.count({ userId, tag: 'watchlist' }),
    tags: await contacts.listTags(userId),
    watched: await contacts.listWatchedHandles(userId, 'x'),
    briefings: await briefings.list(all),
    attempt: await outbox.find(userId, 'key'),
    used: await usage.get({ ...target.spending, userId }),
    subscriptions: await billing.listSubscriptions(userId),
    tokens: await mcpTokens.list(userId),
  };
}
