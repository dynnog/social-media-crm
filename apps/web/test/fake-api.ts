import {
  manualReplyUrl,
  replyCapabilityFor,
  stableId,
  type CommentThread,
  type ConnectedAccount,
  type FeedPost,
  type FeedSourceType,
  type Platform,
  type UnifiedComment,
} from '@social-crm/core';
import { vi } from 'vitest';

export const makeAccount = (platform: Platform, handle: string): ConnectedAccount => ({
  id: stableId('account', platform, handle),
  userId: stableId('user', 'test'),
  platform,
  platformAccountId: handle,
  handle,
  displayName: `${handle} account`,
  status: 'active',
  tokenExpiresAt: null,
});

export function makePost(
  account: ConnectedAccount,
  key: string,
  feedSourceType: FeedSourceType,
): FeedPost {
  return {
    id: stableId('post', account.id, key),
    connectedAccountId: account.id,
    platform: account.platform,
    platformPostId: key,
    feedSourceType,
    replyCapability: replyCapabilityFor(feedSourceType),
    externalUrl: `https://example.com/${account.platform}/${key}`,
    mediaType: 'text',
    mediaUrls: [],
    title: null,
    body: `Body of ${key}`,
    authorHandle: 'author',
    authorDisplayName: 'The Author',
    publishedAt: '2026-01-15T12:00:00.000Z',
    commentCount: 0,
    metrics: { likes: 1_200, shares: null, views: null },
  };
}

export const makeComment = (
  post: FeedPost,
  key: string,
  overrides: Partial<UnifiedComment> = {},
): UnifiedComment => ({
  id: stableId('comment', post.id, key),
  postId: post.id,
  parentCommentId: null,
  platform: post.platform,
  platformCommentId: key,
  body: `Comment ${key}`,
  authorHandle: 'fan',
  authorDisplayName: 'A Fan',
  isOwn: false,
  publishedAt: '2026-01-15T12:05:00.000Z',
  ...overrides,
});

type Handler = () => Response | Promise<Response>;

/** An in-memory stand-in for `apps/api`, installed as `fetch`. */
export function installFakeApi(data: {
  accounts: ConnectedAccount[];
  posts: FeedPost[];
  comments?: UnifiedComment[];
}) {
  const comments = [...(data.comments ?? [])];
  const requests: { method: string; url: URL; body: unknown }[] = [];
  const overrides: { path: RegExp; handler: Handler }[] = [];

  const respond = (url: URL, method: string, body: unknown): Response => {
    if (url.pathname === '/api/accounts') return Response.json({ items: data.accounts });

    if (url.pathname === '/api/feed') {
      const matches = (['platform', 'connectedAccountId', 'feedSourceType'] as const).reduce(
        (posts, key) => {
          const wanted = url.searchParams.get(key);
          return wanted ? posts.filter((post) => post[key] === wanted) : posts;
        },
        data.posts,
      );
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const end = start + Number(url.searchParams.get('limit'));
      const items = matches.slice(start, end).map((post) => ({
        ...post,
        commentCount: comments.filter((comment) => comment.postId === post.id).length,
      }));
      return Response.json({ items, nextCursor: end < matches.length ? String(end) : null });
    }

    const [, postId, resource] = /^\/api\/posts\/([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
    const post = data.posts.find((candidate) => candidate.id === postId);
    if (post && resource === 'comments') {
      const thread: CommentThread = {
        items: comments.filter((comment) => comment.postId === post.id),
        nextCursor: null,
        reply: {
          capability: post.replyCapability,
          connectedAccountId: post.connectedAccountId,
          externalUrl: post.externalUrl,
          manualReplyUrl: manualReplyUrl(post),
        },
      };
      return Response.json(thread);
    }
    if (post && resource === 'replies' && method === 'POST') {
      const { body: text } = body as { body: string };
      const reply = makeComment(post, `reply_${comments.length}`, { body: text, isOwn: true });
      comments.push(reply);
      return Response.json(reply, { status: 201 });
    }
    throw new Error(`The fake API has no route for ${method} ${url.pathname}`);
  };

  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, body });
    const override = overrides.find(({ path }) => path.test(url.pathname));
    return override ? override.handler() : respond(url, method, body);
  });

  return {
    requests,
    to: (path: RegExp) => requests.filter(({ url }) => path.test(url.pathname)),
    /** Replaces matching responses until the returned function is called. */
    intercept(path: RegExp, handler: Handler): () => void {
      const override = { path, handler };
      overrides.unshift(override);
      return () => void overrides.splice(overrides.indexOf(override), 1);
    },
  };
}

export const apiError = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });
