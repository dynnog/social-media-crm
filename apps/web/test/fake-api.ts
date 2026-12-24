import {
  createContactInputSchema,
  finishDraft,
  HandleTakenError,
  manualReplyUrl,
  MCP_META_CONSENT_VERSION,
  MockAiProvider,
  movePipeline,
  parseLinkedInConnections,
  NO_ADD_ONS,
  NOT_IN_PIPELINE,
  replyCapabilityFor,
  repurposeInputSchema,
  resolvePlan,
  stableId,
  ValidationError,
  WATCHLIST_TAG,
  type AccountOverview,
  type AiBriefing,
  type BillingStatus,
  type Capabilities,
  type CommentThread,
  type ConnectedAccount,
  type ContactDetail,
  type ContactPage,
  type ContactSummary,
  type CreateContactInput,
  type CrmContact,
  type FeedPage,
  type FeedPost,
  type FeedSourceType,
  type McpConsent,
  type McpToken,
  type Platform,
  type Subscription,
  type SyncReport,
  type UnifiedComment,
  type UsageOverview,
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
    unansweredCount: 0,
    lastTriagedAt: null,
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
  ...NOT_IN_PIPELINE,
  nextFollowUpAt: null,
  nextFollowUpNote: null,
  createdAt: '2026-01-15T12:00:00.000Z',
  updatedAt: '2026-01-15T12:00:00.000Z',
  ...overrides,
});

export const makeBriefing = (
  key: string,
  overrides: Partial<AiBriefing> & { summary?: string } = {},
): AiBriefing => {
  const { summary = `Summary of ${key}`, ...fields } = overrides;
  return {
    id: stableId('post', 'briefing', key),
    userId: USER_ID,
    kind: 'on_demand',
    briefingDate: '2026-01-15',
    provider: 'mock',
    model: 'mock',
    content: { summary, priorityActions: [], relationshipNudges: [], performanceHighlights: [] },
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
    ...fields,
  };
};

const MOCK_CAPABILITIES: Capabilities = {
  adapterMode: 'mock',
  aiProvider: 'mock',
  aiConfigured: false,
  briefingScheduleEnabled: false,
  oauthEnabled: { meta: false, threads: false, x: false },
};

/** Nothing is used up. */
const PERSONAL: BillingStatus = {
  plan: null,
  trialEndsAt: null,
  subscriptions: [],
  provider: 'mock',
  portalAvailable: false,
};
/** Somebody with this much left of their trial, and with these subscriptions. */
export const makeBilling = (
  trialDays: number,
  subscriptions: Partial<Subscription>[] = [],
): BillingStatus => {
  const trialEndsAt = new Date(Date.now() + trialDays * 86_400_000).toISOString();
  const all = subscriptions.map(
    (item, index): Subscription => ({
      id: `sub_${index}`,
      status: 'active',
      plan: 'creator',
      interval: 'month',
      addOns: NO_ADD_ONS,
      currentPeriodEnd: null,
      cancelsAt: null,
      ...item,
    }),
  );
  return {
    plan: resolvePlan({ trialEndsAt, subscriptions: all, now: new Date() }),
    trialEndsAt,
    subscriptions: all,
    provider: 'stripe',
    portalAvailable: all.length > 0,
  };
};

export const makeUsage = (overrides: Partial<UsageOverview> = {}): UsageOverview => ({
  monthEndsAt: '2026-02-01T00:00:00.000Z',
  x: { accounts: [], capCents: 500, watched: 0, watchedLimit: 25, replyLinksAllowed: false },
  connectedAccounts: { limit: null, used: 0 },
  contacts: { limit: null, used: 0 },
  watchedContacts: { limit: null, used: 0 },
  manualBriefings: { limit: 1, left: 1 },
  aiDrafts: { limit: 100, left: 100 },
  ...overrides,
});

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
  /** Newest first. */
  briefings?: AiBriefing[];
  capabilities?: Capabilities;
  usage?: UsageOverview;
  /** A personal installation, if left out. */
  billing?: BillingStatus;
}) {
  const comments = [...(data.comments ?? [])];
  let contacts = [...(data.contacts ?? [])];
  let briefings = [...(data.briefings ?? [])];
  let tokens: McpToken[] = [];
  let consent: McpConsent = {
    isGranted: false,
    grantedAt: null,
    version: null,
    currentVersion: MCP_META_CONSENT_VERSION,
  };
  const requests: { method: string; url: URL; body: unknown; headers: Headers }[] = [];
  const overrides: { path: RegExp; handler: Handler }[] = [];

  /** Post ids, and how many comments they had when they were marked as handled. */
  const handled = new Map<string, number>();

  const contactOf = (item: FeedPost | UnifiedComment): ContactSummary | null => {
    const match = contacts.find(({ handles }) =>
      handles.some((h) => h.platform === item.platform && h.handle === item.authorHandle),
    );
    if (!match) return null;
    const { id, displayName, tags, pipelineTrack, pipelineStage } = match;
    return { id, displayName, tags, pipelineTrack, pipelineStage };
  };
  const commentsOn = (post: FeedPost) => comments.filter((comment) => comment.postId === post.id);
  /** Simpler than the real rule: only direct answers and later replies to the post count. */
  const countUnanswered = (post: FeedPost): number =>
    post.replyCapability === 'deep_link_only'
      ? 0
      : commentsOn(post).filter(
          (comment, index, thread) =>
            !comment.isOwn &&
            index >= (handled.get(post.id) ?? 0) &&
            !thread.some(
              (other, position) =>
                other.isOwn &&
                (other.parentCommentId === comment.id ||
                  (other.parentCommentId === null && position > index)),
            ),
        ).length;
  const toFeedPost = (post: FeedPost): FeedPost => ({
    ...post,
    contact: contactOf(post),
    commentCount: commentsOn(post).length,
    unansweredCount: countUnanswered(post),
  });

  /** The real rules for input and handles, so that the forms are tested against them. */
  const parseContact = (values: unknown, current: CrmContact | null = null) => {
    const { userId: _userId, ...input } = createContactInputSchema.parse({
      ...current,
      ...(values as CreateContactInput),
      userId: USER_ID,
    });
    const { handles, nextFollowUpAt = null, nextFollowUpNote = null } = input;
    for (const handle of handles) {
      const owner = contacts.find(
        (contact) =>
          contact.id !== current?.id &&
          contact.handles.some((h) => h.platform === handle.platform && h.handle === handle.handle),
      );
      if (owner) throw new HandleTakenError(handle, owner);
    }
    return {
      ...input,
      ...movePipeline(current ?? NOT_IN_PIPELINE, input),
      nextFollowUpAt,
      nextFollowUpNote,
    };
  };

  const listContacts = (params: URLSearchParams): ContactPage => {
    const search = params.get('q')?.toLowerCase() ?? '';
    const tag = params.get('tag');
    const staleDays = params.get('staleDays');
    const track = params.get('pipelineTrack');
    const items = contacts.filter((contact) => {
      const texts = [contact.displayName, contact.notes, ...contact.handles.map((h) => h.handle)];
      const isStale =
        !contact.lastInteractionAt ||
        Date.parse(contact.lastInteractionAt) < Date.now() - Number(staleDays) * 86_400_000;
      return (
        texts.some((text) => text.toLowerCase().includes(search)) &&
        (!tag || contact.tags.includes(tag)) &&
        (!staleDays || isStale) &&
        (!track || contact.pipelineTrack === track) &&
        (!params.has('followUpDue') ||
          (contact.nextFollowUpAt !== null && Date.parse(contact.nextFollowUpAt) <= Date.now()))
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
    const lastInteractionAt = new Date().toISOString();
    if (resource === 'interactions') return save({ lastInteractionAt });
    if (resource === 'follow-up') {
      return save({ lastInteractionAt, nextFollowUpAt: null, nextFollowUpNote: null });
    }
    if (method === 'PATCH') return save(parseContact(body, contact));
    if (method === 'DELETE') {
      contacts = contacts.filter((other) => other.id !== contact.id);
      return new Response(null, { status: 204 });
    }
    const recentPosts = data.posts
      .map(toFeedPost)
      .filter((post) => post.contact?.id === contact.id);
    return Response.json({ ...contact, recentPosts } satisfies ContactDetail);
  };

  const respond = async (url: URL, method: string, body: unknown): Promise<Response> => {
    if (url.pathname === '/api/billing/status') {
      return Response.json(data.billing ?? PERSONAL);
    }
    if (url.pathname === '/api/billing/checkout' || url.pathname === '/api/billing/portal') {
      return Response.json({ url: 'https://checkout.stripe.com/c/1' });
    }
    if (url.pathname === '/api/mcp/tokens') {
      if (method === 'GET') return Response.json({ items: tokens });
      const token: McpToken = {
        id: stableId('contact', 'token', String(tokens.length)),
        label: (body as { label: string }).label,
        prefix: 'ucrm_mcp_abcd',
        createdAt: '2026-01-15T12:00:00.000Z',
        revokedAt: null,
      };
      tokens = [token, ...tokens];
      return Response.json({ ...token, token: 'ucrm_mcp_abcdefgh' }, { status: 201 });
    }
    if (url.pathname.startsWith('/api/mcp/tokens/') && method === 'DELETE') {
      const revokedAt = new Date().toISOString();
      tokens = tokens.map((item) => (url.pathname.endsWith(item.id) ? { ...item, revokedAt } : item));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/mcp/consent') {
      if (method === 'POST') {
        const { granted, version } = body as { granted: boolean; version?: string };
        consent = {
          ...consent,
          isGranted: granted,
          grantedAt: granted ? '2026-01-15T12:00:00.000Z' : null,
          version: granted ? (version ?? null) : null,
        };
      }
      return Response.json(consent);
    }
    if (url.pathname === '/api/briefings') {
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const end = start + Number(url.searchParams.get('limit'));
      return Response.json({
        items: briefings.slice(start, end),
        nextCursor: end < briefings.length ? String(end) : null,
      });
    }
    if (url.pathname === '/api/briefings/generate') {
      const briefing = makeBriefing(`generated ${briefings.length}`, {
        createdAt: new Date().toISOString(),
      });
      briefings = [briefing, ...briefings];
      return Response.json(briefing, { status: 201 });
    }
    if (url.pathname === '/api/ai/repurpose') {
      const input = repurposeInputSchema.parse({ ...(body as object), userId: USER_ID });
      const post = data.posts.find(({ id }) => id === input.sourcePostId);
      const drafts = await new MockAiProvider().generateRepurposeDrafts({
        source: {
          platform: input.sourcePlatform ?? 'other',
          title: input.title ?? null,
          text: input.contentOrTranscript ?? post?.body ?? '',
          url: input.sourceUrl ?? null,
          metrics: null,
        },
        targetPlatforms: input.targetPlatforms,
        tone: null,
        notes: null,
        callToAction: input.callToAction ?? null,
      });
      return Response.json({ drafts: drafts.map(finishDraft) });
    }
    if (url.pathname === '/api/contacts/feed-selection') {
      const { includeIds, excludeIds } = body as { includeIds: string[]; excludeIds: string[] };
      const before = contacts;
      contacts = contacts.map((contact) => {
        const others = contact.tags.filter((tag) => tag !== WATCHLIST_TAG);
        if (excludeIds.includes(contact.id)) return { ...contact, tags: others };
        return includeIds.includes(contact.id)
          ? { ...contact, tags: [...others, WATCHLIST_TAG] }
          : contact;
      });
      const isIn = (contact: CrmContact) => contact.tags.includes(WATCHLIST_TAG);
      return Response.json({
        added: contacts.filter((contact, index) => isIn(contact) && !isIn(before[index] ?? contact))
          .length,
        removed: before.filter((contact, index) => isIn(contact) && !isIn(contacts[index] ?? contact))
          .length,
        inFeed: contacts.filter(isIn).length,
      });
    }
    if (url.pathname === '/api/contacts/import/linkedin-csv') {
      try {
        const { connections, duplicates, ...counts } = parseLinkedInConnections((body as { csv: string }).csv);
        const known = new Set(contacts.flatMap((contact) => contact.handles.map((h) => h.handle)));
        const added = connections.filter(({ handle }) => !known.has(handle));
        contacts = [
          ...added.map(({ displayName, handle, headline }) =>
            makeContact(displayName, { notes: headline, handles: [{ platform: 'linkedin', handle }] }),
          ),
          ...contacts,
        ];
        const skipped = connections.length - added.length + duplicates;
        return Response.json({ imported: added.length, skipped, overLimit: 0, ...counts });
      } catch (error) {
        if (error instanceof ValidationError) return apiError(400, error.code, error.message);
        throw error;
      }
    }
    if (url.pathname === '/api/contacts/import/x-following') {
      const { limit } = body as { limit: number };
      return Response.json({ imported: limit, skipped: 1, overLimit: 0, budgetLimited: false });
    }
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
    if (url.pathname === '/api/usage') return Response.json(data.usage ?? makeUsage());
    if (url.pathname === '/api/sync') {
      return Response.json(makeReport(data.accounts.map(({ id }) => ({ connectedAccountId: id }))));
    }

    if (url.pathname === '/api/feed') {
      const matches = (['platform', 'connectedAccountId', 'feedSourceType'] as const).reduce(
        (posts, key) => {
          const wanted = url.searchParams.get(key);
          return wanted ? posts.filter((post) => post[key] === wanted) : posts;
        },
        data.posts.map(toFeedPost),
      );
      const contactId = url.searchParams.get('contactId');
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const end = start + Number(url.searchParams.get('limit'));
      const sinceDays = url.searchParams.get('sinceDays');
      const oldest = sinceDays ? Date.now() - Number(sinceDays) * 86_400_000 : 0;
      const matching = matches.filter(
        (post) =>
          (!contactId || post.contact?.id === contactId) && Date.parse(post.publishedAt) >= oldest,
      );
      const waiting = matching.filter((post) => post.unansweredCount > 0);
      const visible = url.searchParams.has('needsReply') ? waiting : matching;
      return Response.json({
        items: visible.slice(start, end),
        nextCursor: end < visible.length ? String(end) : null,
        needsReplyCount: waiting.length,
      } satisfies FeedPage);
    }

    const [, postId, resource] = /^\/api\/posts\/([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
    const post = data.posts.find((candidate) => candidate.id === postId);
    if (post && resource === 'comments') {
      const thread: CommentThread = {
        items: commentsOn(post).map((comment) => ({ ...comment, contact: contactOf(comment) })),
        nextCursor: null,
        unansweredCount: countUnanswered(post),
        reply: {
          capability: post.replyCapability,
          connectedAccountId: post.connectedAccountId,
          externalUrl: post.externalUrl,
          manualReplyUrl: manualReplyUrl(post),
        },
      };
      return Response.json(thread);
    }
    if (post && resource === 'triage' && method === 'POST') {
      handled.set(post.id, commentsOn(post).length);
      return Response.json(toFeedPost(post));
    }
    if (post && resource === 'replies' && method === 'POST') {
      const { body: text, parentCommentId } = body as {
        body: string;
        parentCommentId: string | null;
      };
      const reply = makeComment(post, `reply_${comments.length}`, {
        body: text,
        parentCommentId,
        isOwn: true,
      });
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
