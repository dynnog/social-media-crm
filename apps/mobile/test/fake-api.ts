import {
  finishDraft,
  MCP_META_CONSENT_VERSION,
  NOT_IN_PIPELINE,
  replyCapabilityFor,
  WATCHLIST_TAG,
  type AccountOverview,
  type AiBriefing,
  type BillingStatus,
  type CommentThread,
  type ContactPage,
  type ContactSummary,
  type CrmContact,
  type FeedPage,
  type FeedPost,
  type FeedSourceType,
  type McpConsent,
  type Platform,
  type RepurposeInput,
  type SyncReport,
  type UnifiedComment,
  type UsageOverview,
} from '@social-crm/core/client';

const USER_ID = '00000000-0000-4000-8000-000000000000';
const ids = new Map<string, string>();
/** The same id for the same name. */
function idOf(name: string): string {
  const id = ids.get(name) ?? `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`;
  ids.set(name, id);
  return id;
}

export const makeAccount = (platform: Platform, handle: string): AccountOverview => ({
  id: idOf(`account ${platform} ${handle}`),
  userId: USER_ID,
  platform,
  platformAccountId: handle,
  handle,
  displayName: `${handle} account`,
  status: 'active',
  tokenExpiresAt: null,
  lastSync: null,
});

export const makePost = (
  account: AccountOverview,
  key: string,
  feedSourceType: FeedSourceType,
  overrides: Partial<FeedPost> = {},
): FeedPost => ({
  id: idOf(`post ${key}`),
  connectedAccountId: account.id,
  platform: account.platform,
  platformPostId: key,
  feedSourceType,
  replyCapability: replyCapabilityFor(feedSourceType),
  externalUrl: account.platform === 'x' ? `https://x.com/a/status/${key}` : `https://www.${account.platform}.com/p/${key}`,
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
  unansweredCount: 0,
  lastTriagedAt: null,
  ...overrides,
});

export const makeComment = (
  post: FeedPost,
  key: string,
  overrides: Partial<UnifiedComment> = {},
): UnifiedComment => ({
  id: idOf(`comment ${key}`),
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

export const makeContact = (
  displayName: string,
  overrides: Partial<CrmContact> = {},
): CrmContact => ({
  id: idOf(`contact ${displayName}`),
  userId: USER_ID,
  displayName,
  notes: '',
  tags: [],
  handles: [],
  lastInteractionAt: null,
  ...NOT_IN_PIPELINE,
  nextFollowUpAt: null,
  nextFollowUpNote: null,
  createdAt: '2026-01-15T12:00:00.000Z',
  updatedAt: '2026-01-15T12:00:00.000Z',
  ...overrides,
});

export const makeBriefing = (key: string): AiBriefing => ({
  id: idOf(`briefing ${key}`),
  userId: USER_ID,
  kind: 'on_demand',
  briefingDate: '2026-01-15',
  provider: 'mock',
  model: 'mock',
  content: {
    summary: `Summary of ${key}`,
    priorityActions: [],
    relationshipNudges: [],
    performanceHighlights: [],
  },
  context: {
    lastSyncedAt: null,
    accountCount: 0,
    unanswered: { commentCount: 0, postCount: 0, comments: [] },
    followUps: { dueCount: 0, due: [] },
    stalled: [],
    outOfTouch: [],
    pipeline: [],
    performance: [],
  },
  createdAt: '2026-01-15T12:00:00.000Z',
});

/** Nothing is used up. */
export const makeUsage = (overrides: Partial<UsageOverview> = {}): UsageOverview => ({
  connectedAccounts: { limit: null, used: 0 },
  contacts: { limit: null, used: 0 },
  watchedContacts: { limit: null, used: 0 },
  monthEndsAt: '2026-02-01T00:00:00.000Z',
  x: { accounts: [], capCents: 500, watched: 0, watchedLimit: 25, replyLinksAllowed: false },
  manualBriefings: { limit: 1, left: 1 },
  aiDrafts: { limit: 100, left: 100 },
  ...overrides,
});

export const apiError = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });

interface Request {
  method: string;
  path: string;
  params: Record<string, string>;
  body: unknown;
  headers: Headers;
}

/** An in-memory stand-in for `apps/api`, installed as `fetch`. */
export function installFakeApi(data: {
  accounts?: AccountOverview[];
  posts?: FeedPost[];
  comments?: UnifiedComment[];
  contacts?: CrmContact[];
  /** Newest first. */
  briefings?: AiBriefing[];
}) {
  const { accounts = [], posts = [] } = data;
  const comments = [...(data.comments ?? [])];
  let contacts = [...(data.contacts ?? [])];
  let briefings = [...(data.briefings ?? [])];
  const requests: Request[] = [];
  let consent: McpConsent = {
    isGranted: false,
    grantedAt: null,
    version: null,
    currentVersion: MCP_META_CONSENT_VERSION,
  };
  const overrides: { path: RegExp; handler: () => Response | Promise<Response> }[] = [];

  const contactOf = (item: FeedPost | UnifiedComment): ContactSummary | null => {
    const match = contacts.find(({ handles }) =>
      handles.some((h) => h.platform === item.platform && h.handle === item.authorHandle),
    );
    if (!match) return null;
    const { id, displayName, tags, pipelineTrack, pipelineStage } = match;
    return { id, displayName, tags, pipelineTrack, pipelineStage };
  };
  const paginate = <T>(items: T[], params: Record<string, string>) => {
    const start = Number(params['cursor'] ?? 0);
    const end = start + Number(params['limit']);
    return {
      items: items.slice(start, end),
      nextCursor: end < items.length ? String(end) : null,
    };
  };
  const changeContact = (id: string | undefined, change: Partial<CrmContact>): Response => {
    contacts = contacts.map((contact) => (contact.id === id ? { ...contact, ...change } : contact));
    const contact = contacts.find((other) => other.id === id);
    return contact ? Response.json(contact) : apiError(404, 'NOT_FOUND', 'No contact found');
  };

  const respond = ({ method, path, params, body }: Request): Response => {
    const [, , resource, id, action] = path.split('/');
    if (path === '/health') return Response.json({ status: 'ok' });
    if (path === '/api/config/capabilities') {
      return Response.json({
        adapterMode: 'mock',
        aiProvider: 'mock',
        aiConfigured: false,
        briefingScheduleEnabled: false,
        oauthEnabled: { meta: false, threads: false, x: false },
      });
    }
    if (path === '/api/billing/status') {
      // A personal installation, unless a test says something else.
      return Response.json({
        plan: null,
        trialEndsAt: null,
        subscriptions: [],
        provider: 'mock',
        portalAvailable: false,
      } satisfies BillingStatus);
    }
    if (path === '/api/mcp/consent') {
      if (method === 'POST') {
        const { granted, version = null } = body as { granted: boolean; version?: string };
        consent = {
          ...consent,
          isGranted: granted,
          grantedAt: granted ? '2026-01-15T12:00:00.000Z' : null,
          version: granted ? version : null,
        };
      }
      return Response.json(consent);
    }
    if (path === '/api/usage') return Response.json(makeUsage());
    if (path === '/api/accounts') return Response.json({ items: accounts });
    if (path === '/api/sync') {
      const report: SyncReport = { accounts: [], newPosts: 2, newComments: 1, budgetLimited: false };
      return Response.json(report);
    }
    if (path === '/api/feed') {
      const matching = posts
        .filter((post) => !params['platform'] || post.platform === params['platform'])
        .filter((post) => !params['feedSourceType'] || post.feedSourceType === params['feedSourceType'])
        .map((post) => ({ ...post, contact: contactOf(post) }));
      const waiting = matching.filter((post) => post.unansweredCount > 0);
      const page = paginate(params['needsReply'] ? waiting : matching, params);
      return Response.json({ ...page, needsReplyCount: waiting.length } satisfies FeedPage);
    }
    if (resource === 'posts') {
      const post = posts.find((other) => other.id === id);
      if (!post) return apiError(404, 'NOT_FOUND', 'No post found');
      if (action === 'triage') return Response.json({ ...post, unansweredCount: 0 });
      if (action === 'replies') {
        const reply = body as { body: string; parentCommentId: string | null };
        const comment = makeComment(post, `reply ${comments.length}`, {
          body: reply.body,
          parentCommentId: reply.parentCommentId,
          isOwn: true,
        });
        comments.push(comment);
        return Response.json(comment, { status: 201 });
      }
      const thread = comments
        .filter((comment) => comment.postId === post.id)
        .map((comment) => ({ ...comment, contact: contactOf(comment) }));
      return Response.json({
        ...paginate(thread, params),
        unansweredCount: post.unansweredCount,
        reply: {
          capability: post.replyCapability,
          connectedAccountId: post.connectedAccountId,
          externalUrl: post.externalUrl,
          manualReplyUrl: post.externalUrl,
        },
      } satisfies CommentThread);
    }
    if (path === '/api/contacts/feed-selection') {
      const { includeIds, excludeIds } = body as { includeIds: string[]; excludeIds: string[] };
      contacts = contacts.map((contact) => {
        const others = contact.tags.filter((tag) => tag !== WATCHLIST_TAG);
        if (includeIds.includes(contact.id)) return { ...contact, tags: [...others, WATCHLIST_TAG] };
        return excludeIds.includes(contact.id) ? { ...contact, tags: others } : contact;
      });
      return Response.json({ added: includeIds.length, removed: excludeIds.length, inFeed: 0 });
    }
    if (path === '/api/contacts' && method === 'POST') {
      const values = body as CrmContact;
      const contact = makeContact(values.displayName, values);
      contacts = [contact, ...contacts];
      return Response.json(contact, { status: 201 });
    }
    if (path === '/api/contacts') {
      const matching = contacts
        .filter(({ displayName }) => displayName.toLowerCase().includes(params['q'] ?? ''))
        .filter((contact) => !params['pipelineTrack'] || contact.pipelineTrack === params['pipelineTrack'])
        .filter((contact) => !params['followUpDue'] || contact.nextFollowUpAt !== null);
      return Response.json({ ...paginate(matching, params), tags: [] } satisfies ContactPage);
    }
    if (resource === 'contacts') {
      const lastInteractionAt = new Date().toISOString();
      if (action === 'interactions') return changeContact(id, { lastInteractionAt });
      if (action === 'follow-up') {
        return changeContact(id, { lastInteractionAt, nextFollowUpAt: null, nextFollowUpNote: null });
      }
      if (method === 'PATCH') return changeContact(id, body as Partial<CrmContact>);
      const contact = contacts.find((other) => other.id === id);
      return contact
        ? Response.json({ ...contact, recentPosts: [] })
        : apiError(404, 'NOT_FOUND', 'No contact found');
    }
    if (path === '/api/briefings') return Response.json(paginate(briefings, params));
    if (path === '/api/briefings/generate') {
      const briefing = makeBriefing(`number ${briefings.length + 1}`);
      briefings = [briefing, ...briefings];
      return Response.json(briefing, { status: 201 });
    }
    if (path === '/api/ai/repurpose') {
      const { targetPlatforms } = body as Omit<RepurposeInput, 'userId'>;
      const drafts = targetPlatforms.map((platform) =>
        finishDraft({
          platform: platform as 'x' | 'threads',
          hook: `Hook for ${platform}`,
          body: 'The story',
          hashtags: ['tag'],
          suggestedCta: '',
        }),
      );
      return Response.json({ drafts });
    }
    return apiError(404, 'ROUTE_NOT_FOUND', `No route for ${method} ${path}`);
  };

  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    const request: Request = {
      method: init?.method ?? 'GET',
      path: pathname,
      params: Object.fromEntries(searchParams),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      headers: new Headers(init?.headers),
    };
    requests.push(request);
    return overrides.find(({ path }) => path.test(pathname))?.handler() ?? respond(request);
  });

  return {
    /** The requests to a path so far. */
    requests,
    to: (path: RegExp) => requests.filter((request) => path.test(request.path)),
    /** Answers a path differently until the returned function is called. */
    intercept(path: RegExp, handler: () => Response | Promise<Response>) {
      const override = { path, handler };
      overrides.unshift(override);
      return () => void overrides.splice(overrides.indexOf(override), 1);
    },
    addBriefing(key: string) {
      briefings = [makeBriefing(key), ...briefings];
    },
  };
}
