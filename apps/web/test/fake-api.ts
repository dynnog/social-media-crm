import {
  createContactInputSchema,
  HandleTakenError,
  manualReplyUrl,
  replyCapabilityFor,
  stableId,
  type AccountOverview,
  type Capabilities,
  type CommentThread,
  type ConnectedAccount,
  type ContactDetail,
  type ContactPage,
  type CreateContactInput,
  type CrmContact,
  type FeedPost,
  type FeedSourceType,
  type Platform,
  type SyncReport,
  type UnifiedComment,
} from '@social-crm/core';
import { vi } from 'vitest';

export const makeAccount = (
  platform: Platform,
  handle: string,
  overrides: Partial<AccountOverview> = {},
): AccountOverview => ({
  id: stableId('account', platform, handle),
  userId: stableId('user', 'test'),
  platform,
  platformAccountId: handle,
  handle,
  displayName: `${handle} account`,
  status: 'active',
  tokenExpiresAt: null,
  lastSync: null,
  ...overrides,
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
    contact: null,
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

const USER_ID = stableId('user', 'test');

export const makeContact = (
  displayName: string,
  overrides: Partial<CrmContact> = {},
): CrmContact => ({
  id: stableId('contact', displayName),
  userId: USER_ID,
  displayName,
  notes: '',
  tags: [],
  handles: [],
  lastInteractionAt: null,
  createdAt: '2026-01-15T12:00:00.000Z',
  updatedAt: '2026-01-15T12:00:00.000Z',
  ...overrides,
});

const MOCK_CAPABILITIES: Capabilities = {
  adapterMode: 'mock',
  oauthEnabled: { meta: false, threads: false, x: false },
};

export function makeReport(accounts: Partial<SyncReport['accounts'][number]>[]): SyncReport {
  const results = accounts.map((account) => ({
    connectedAccountId: stableId('account', 'none'),
    status: 'ok' as const,
    newPosts: 0,
    newComments: 0,
    message: null,
    ...account,
  }));
  return {
    accounts: results,
    newPosts: results.reduce((sum, result) => sum + result.newPosts, 0),
    newComments: results.reduce((sum, result) => sum + result.newComments, 0),
    budgetLimited: results.some((result) => result.status === 'budget_limited'),
  };
}

type Handler = () => Response | Promise<Response>;

/** An in-memory stand-in for `apps/api`, installed as `fetch`. */
export function installFakeApi(data: {
  accounts: AccountOverview[];
  posts: FeedPost[];
  comments?: UnifiedComment[];
  contacts?: CrmContact[];
  capabilities?: Capabilities;
}) {
  const comments = [...(data.comments ?? [])];
  let contacts = [...(data.contacts ?? [])];
  const requests: { method: string; url: URL; body: unknown; headers: Headers }[] = [];
  const overrides: { path: RegExp; handler: Handler }[] = [];

  const withContact = (post: FeedPost): FeedPost => {
    const match = contacts.find(({ handles }) =>
      handles.some((h) => h.platform === post.platform && h.handle === post.authorHandle),
    );
    return {
      ...post,
      contact: match ? { id: match.id, displayName: match.displayName, tags: match.tags } : null,
    };
  };

  /** The real rules for input and handles, so that the forms are tested against them. */
  const parseContact = (values: unknown, contactId?: string) => {
    const { displayName, notes, tags, handles } = createContactInputSchema.parse({
      ...(values as CreateContactInput),
      userId: USER_ID,
    });
    for (const handle of handles) {
      const owner = contacts.find(
        (contact) =>
          contact.id !== contactId &&
          contact.handles.some((h) => h.platform === handle.platform && h.handle === handle.handle),
      );
      if (owner) throw new HandleTakenError(handle, owner);
    }
    return { displayName, notes, tags, handles };
  };

  const listContacts = (params: URLSearchParams): ContactPage => {
    const search = params.get('q')?.toLowerCase() ?? '';
    const tag = params.get('tag');
    const staleDays = params.get('staleDays');
    const items = contacts.filter((contact) => {
      const texts = [contact.displayName, contact.notes, ...contact.handles.map((h) => h.handle)];
      const isStale =
        !contact.lastInteractionAt ||
        Date.parse(contact.lastInteractionAt) < Date.now() - Number(staleDays) * 86_400_000;
      return (
        texts.some((text) => text.toLowerCase().includes(search)) &&
        (!tag || contact.tags.includes(tag)) &&
        (!staleDays || isStale)
      );
    });
    const start = Number(params.get('cursor') ?? 0);
    const end = start + Number(params.get('limit'));
    return {
      items: items.slice(start, end),
      nextCursor: end < items.length ? String(end) : null,
      tags: [...new Set(contacts.flatMap((contact) => contact.tags))].sort(),
    };
  };

  const respondWithContact = (
    contact: CrmContact,
    resource: string | undefined,
    method: string,
    body: unknown,
  ): Response => {
    const save = (changes: Partial<CrmContact>): Response => {
      const saved = { ...contact, ...changes };
      contacts = contacts.map((other) => (other.id === contact.id ? saved : other));
      return Response.json(saved);
    };
    if (resource === 'interactions') return save({ lastInteractionAt: new Date().toISOString() });
    if (method === 'PATCH') return save(parseContact(body, contact.id));
    if (method === 'DELETE') {
      contacts = contacts.filter((other) => other.id !== contact.id);
      return new Response(null, { status: 204 });
    }
    const recentPosts = data.posts
      .map(withContact)
      .filter((post) => post.contact?.id === contact.id);
    return Response.json({ ...contact, recentPosts } satisfies ContactDetail);
  };

  const respond = (url: URL, method: string, body: unknown): Response => {
    if (url.pathname.startsWith('/api/contacts')) {
      const [contactId, resource] = url.pathname.split('/').slice(3);
      try {
        if (contactId) {
          const contact = contacts.find((candidate) => candidate.id === contactId);
          return contact
            ? respondWithContact(contact, resource, method, body)
            : apiError(404, 'NOT_FOUND', `No contact found with id ${contactId}`);
        }
        if (method === 'GET') return Response.json(listContacts(url.searchParams));
        const { displayName, ...fields } = parseContact(body);
        const contact = makeContact(displayName, fields);
        contacts = [contact, ...contacts];
        return Response.json(contact, { status: 201 });
      } catch (error) {
        if (error instanceof HandleTakenError) return apiError(409, error.code, error.message);
        throw error;
      }
    }

    if (url.pathname === '/api/accounts') return Response.json({ items: data.accounts });

    if (url.pathname === '/api/config/capabilities') {
      return Response.json(data.capabilities ?? MOCK_CAPABILITIES);
    }
    if (url.pathname === '/api/sync') {
      return Response.json(makeReport(data.accounts.map(({ id }) => ({ connectedAccountId: id }))));
    }

    if (url.pathname === '/api/feed') {
      const matches = (['platform', 'connectedAccountId', 'feedSourceType'] as const).reduce(
        (posts, key) => {
          const wanted = url.searchParams.get(key);
          return wanted ? posts.filter((post) => post[key] === wanted) : posts;
        },
        data.posts.map(withContact),
      );
      const contactId = url.searchParams.get('contactId');
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const end = start + Number(url.searchParams.get('limit'));
      const visible = matches.filter((post) => !contactId || post.contact?.id === contactId);
      const items = visible.slice(start, end).map((post) => ({
        ...post,
        commentCount: comments.filter((comment) => comment.postId === post.id).length,
      }));
      return Response.json({ items, nextCursor: end < visible.length ? String(end) : null });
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
    requests.push({ method, url, body, headers: new Headers(init.headers) });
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
