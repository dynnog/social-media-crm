import {
  accountOverviewSchema,
  aiBriefingSchema,
  apiErrorSchema,
  billingLinkSchema,
  billingStatusSchema,
  briefingPageSchema,
  capabilitiesSchema,
  commentThreadSchema,
  contactDetailSchema,
  contactPageSchema,
  crmContactSchema,
  feedPageSchema,
  feedPostSchema,
  feedSelectionResultSchema,
  linkedInImportResultSchema,
  mcpConsentSchema,
  mcpTokenListSchema,
  newMcpTokenSchema,
  repurposeResultSchema,
  syncReportSchema,
  unifiedCommentSchema,
  usageOverviewSchema,
  xFollowingImportResultSchema,
  type AccountOverview,
  type AiBriefing,
  type BillingLink,
  type BillingStatus,
  type Capabilities,
  type CommentThread,
  type ContactDetail,
  type ContactPage,
  type CrmContact,
  type CreateCheckoutInput,
  type CrmContactHandle,
  type FeedPage,
  type FeedPost,
  type FeedSelectionResult,
  type FeedSourceType,
  type ImportXFollowingInput,
  type LinkedInImportResult,
  type McpConsent,
  type McpToken,
  type NewMcpToken,
  type OAuthProviderName,
  type Page,
  type PipelineStage,
  type PipelineTrack,
  type Platform,
  type RepurposeInput,
  type RepurposeResult,
  type SetFeedSelectionInput,
  type SyncReport,
  type UnifiedComment,
  type UsageOverview,
  type XFollowingImportResult,
} from '@social-crm/core';
import { z } from 'zod';
import { getAccessToken, renewAccessToken } from './auth';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const TIMEOUT_MS = 15_000;
/** Threads prepares a reply for up to half a minute before it is published. */
const REPLY_TIMEOUT_MS = 90_000;
/** A first sync can make dozens of requests. */
const SYNC_TIMEOUT_MS = 300_000;
/** The API itself gives up on the AI provider after two minutes. */
const AI_TIMEOUT_MS = 150_000;
/** Thousands of contacts are saved at once. */
const IMPORT_TIMEOUT_MS = 60_000;
const BRIEFINGS_PAGE_SIZE = 10;
const COMMENTS_PAGE_SIZE = 100;

export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    message: string,
    /** The API's stable error code, or `UNREACHABLE` if there was no usable response. */
    readonly code: string,
    /** `null` if the API did not answer. */
    readonly status: number | null,
  ) {
    super(message);
  }

  /** The API is down or broken, as opposed to having rejected the request. */
  get isOutage(): boolean {
    return this.status === null || this.status >= 500;
  }
}

/** Sends a request as whoever is signed in, if there are logins. */
async function send(path: string, init: RequestInit): Promise<Response> {
  const sendWith = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('authorization', `Bearer ${token}`);
    return fetch(`${API_URL}${path}`, { ...init, headers });
  };
  const token = await getAccessToken();
  const response = await sendWith(token);
  if (response.status !== 401 || !token) return response;
  // Refused before anything was done, so this can be sent again, whatever it is.
  const renewed = await renewAccessToken();
  return renewed ? sendWith(renewed) : response;
}

async function request<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  init: RequestInit = {},
  timeoutMs = TIMEOUT_MS,
): Promise<z.output<Schema>> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let body: unknown;
  try {
    response = await send(path, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
    body = await response.json().catch(() => null);
  } catch (error) {
    // Cancelled by the caller, for example because the filters changed.
    if (init.signal?.aborted) throw error;
    throw new ApiError("Can't reach the API. Check that it is running.", 'UNREACHABLE', null);
  }

  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(body);
    if (parsed.success) {
      const { message, code } = parsed.data.error;
      throw new ApiError(message, code, response.status);
    }
    throw new ApiError(
      `The API returned an error (${response.status}).`,
      'UNKNOWN',
      response.status,
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError('The API sent a response this app does not understand.', 'BAD_RESPONSE', response.status);
  }
  return parsed.data;
}

export interface FeedFilters {
  platform: Platform | null;
  connectedAccountId: string | null;
  feedSourceType: FeedSourceType | null;
  /** Only posts by this contact. */
  contactId: string | null;
  /** Only posts with comments that are waiting for an answer. */
  needsReply: true | null;
  /** Only posts from this many days up to now. */
  sinceDays: number | null;
}

export interface ContactFilters {
  search: string;
  tag: string | null;
  staleDays: number | null;
  /** Only contacts whose follow-up is due. */
  followUpDue: true | null;
  pipelineTrack: PipelineTrack | null;
}

/** What the contact form edits. */
export interface ContactValues {
  displayName: string;
  notes: string;
  tags: string[];
  handles: CrmContactHandle[];
  pipelineTrack: PipelineTrack | null;
  pipelineStage: PipelineStage | null;
  nextFollowUpAt: string | null;
  nextFollowUpNote: string | null;
}

const query = (params: Record<string, string | number | true | null>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) search.set(key, String(value));
  }
  return search.toString();
};

const jsonRequest = (method: 'POST' | 'PATCH', body: object): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const accountListSchema = z.object({ items: z.array(accountOverviewSchema) });

/**
 * Leads to the platform's login page and back to this app. A link, not a request. Only for a
 * personal installation. Elsewhere, `startLogin` says who is asking.
 */
export const loginUrl = (provider: OAuthProviderName): string =>
  `${API_URL}/api/oauth/${provider}/start`;

export const startLogin = (provider: OAuthProviderName): Promise<BillingLink> =>
  request(`/api/oauth/${provider}/start`, billingLinkSchema, jsonRequest('POST', {}));

const loginResultSchema = z.object({
  connectedAccountIds: z.array(z.string()),
  leftOut: z.number(),
});
/** With what the platform sent back. Works once. */
export const completeLogin = (
  provider: OAuthProviderName,
  result: { code?: string | undefined; state?: string | undefined },
): Promise<z.output<typeof loginResultSchema>> =>
  request(`/api/oauth/${provider}/complete`, loginResultSchema, jsonRequest('POST', result));

export const fetchBilling = (signal?: AbortSignal): Promise<BillingStatus> =>
  request('/api/billing/status', billingStatusSchema, { signal });

export type Purchase = Pick<CreateCheckoutInput, 'plan' | 'interval' | 'addOns'>;
/** Returns the page to pay on. */
export const createCheckout = (purchase: Purchase): Promise<BillingLink> => {
  const page = `${window.location.origin}/settings`;
  return request(
    '/api/billing/checkout',
    billingLinkSchema,
    jsonRequest('POST', { ...purchase, successUrl: `${page}?billing=done`, cancelUrl: page }),
  );
};

/** Returns the page with invoices, the card, and the way to cancel. */
export const createPortal = (): Promise<BillingLink> =>
  request(
    '/api/billing/portal',
    billingLinkSchema,
    jsonRequest('POST', { returnUrl: `${window.location.origin}/settings` }),
  );

export async function fetchMcpTokens(signal?: AbortSignal): Promise<McpToken[]> {
  return (await request('/api/mcp/tokens', mcpTokenListSchema, { signal })).items;
}
export const createMcpToken = (label: string): Promise<NewMcpToken> =>
  request('/api/mcp/tokens', newMcpTokenSchema, jsonRequest('POST', { label }));
export const revokeMcpToken = (tokenId: string): Promise<null> =>
  request(`/api/mcp/tokens/${encodeURIComponent(tokenId)}`, z.null(), { method: 'DELETE' });

export const fetchMcpConsent = (signal?: AbortSignal): Promise<McpConsent> =>
  request('/api/mcp/consent', mcpConsentSchema, { signal });
/** With the version that the user was shown, or `null` to take their consent back. */
export const setMcpConsent = (version: string | null): Promise<McpConsent> =>
  request(
    '/api/mcp/consent',
    mcpConsentSchema,
    jsonRequest('POST', version === null ? { granted: false } : { granted: true, version }),
  );

export const fetchCapabilities = (signal?: AbortSignal): Promise<Capabilities> =>
  request('/api/config/capabilities', capabilitiesSchema, { signal });

export const fetchUsage = (signal?: AbortSignal): Promise<UsageOverview> =>
  request('/api/usage', usageOverviewSchema, { signal });

export const syncNow = (): Promise<SyncReport> =>
  request('/api/sync', syncReportSchema, jsonRequest('POST', {}), SYNC_TIMEOUT_MS);

export function fetchContacts(
  { search, ...filters }: ContactFilters,
  limit: number,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ContactPage> {
  const params = query({ q: search || null, ...filters, cursor, limit });
  return request(`/api/contacts?${params}`, contactPageSchema, { signal });
}

export type FeedSelection = Required<Omit<SetFeedSelectionInput, 'userId'>>;

/** Chooses whose posts the next syncs read. */
export const setFeedSelection = (selection: FeedSelection): Promise<FeedSelectionResult> =>
  request(
    '/api/contacts/feed-selection',
    feedSelectionResultSchema,
    jsonRequest('POST', selection),
  );

export const importLinkedInCsv = (csv: string): Promise<LinkedInImportResult> =>
  request(
    '/api/contacts/import/linkedin-csv',
    linkedInImportResultSchema,
    jsonRequest('POST', { csv }),
    IMPORT_TIMEOUT_MS,
  );

export const importXFollowing = (
  input: Omit<ImportXFollowingInput, 'userId'>,
): Promise<XFollowingImportResult> =>
  request(
    '/api/contacts/import/x-following',
    xFollowingImportResultSchema,
    jsonRequest('POST', input),
    IMPORT_TIMEOUT_MS,
  );

export const fetchContact = (contactId: string, signal?: AbortSignal): Promise<ContactDetail> =>
  request(`/api/contacts/${encodeURIComponent(contactId)}`, contactDetailSchema, { signal });

export const createContact = (values: ContactValues): Promise<CrmContact> =>
  request('/api/contacts', crmContactSchema, jsonRequest('POST', values));

/** Fields left out stay as they are. */
export const updateContact = (
  contactId: string,
  values: Partial<ContactValues>,
): Promise<CrmContact> =>
  request(`/api/contacts/${encodeURIComponent(contactId)}`, crmContactSchema, jsonRequest('PATCH', values));

export const deleteContact = (contactId: string): Promise<null> =>
  request(`/api/contacts/${encodeURIComponent(contactId)}`, z.null(), { method: 'DELETE' });

/** Notes that the user has just been in touch with the contact. */
export const recordInteraction = (contactId: string): Promise<CrmContact> =>
  request(
    `/api/contacts/${encodeURIComponent(contactId)}/interactions`,
    crmContactSchema,
    jsonRequest('POST', {}),
  );

/** Notes the interaction and clears the follow-up. */
export const completeFollowUp = (contactId: string): Promise<CrmContact> =>
  request(
    `/api/contacts/${encodeURIComponent(contactId)}/follow-up/complete`,
    crmContactSchema,
    jsonRequest('POST', {}),
  );

export async function fetchAccounts(signal?: AbortSignal): Promise<AccountOverview[]> {
  return (await request('/api/accounts', accountListSchema, { signal })).items;
}

export function fetchFeed(
  filters: Partial<FeedFilters>,
  limit: number,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<FeedPage> {
  const search = query({ ...filters, cursor, limit });
  return request(`/api/feed?${search}`, feedPageSchema, { signal });
}

/** Marks the post's comments as handled, without a reply. */
export const triagePost = (postId: string): Promise<FeedPost> =>
  request(
    `/api/posts/${encodeURIComponent(postId)}/triage`,
    feedPostSchema,
    jsonRequest('POST', {}),
  );

export function fetchComments(
  postId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<CommentThread> {
  const search = query({ cursor, limit: COMMENTS_PAGE_SIZE });
  return request(
    `/api/posts/${encodeURIComponent(postId)}/comments?${search}`,
    commentThreadSchema,
    { signal },
  );
}

export function sendReply(
  postId: string,
  reply: { connectedAccountId: string; parentCommentId: string | null; body: string },
  /** Reuse it to retry the same reply: the API then never posts it twice. */
  idempotencyKey: string,
): Promise<UnifiedComment> {
  return request(
    `/api/posts/${encodeURIComponent(postId)}/replies`,
    unifiedCommentSchema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify(reply),
    },
    REPLY_TIMEOUT_MS,
  );
}

export function fetchBriefings(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<AiBriefing>> {
  const search = query({ cursor, limit: BRIEFINGS_PAGE_SIZE });
  return request(`/api/briefings?${search}`, briefingPageSchema, { signal });
}

export const generateBriefing = (): Promise<AiBriefing> =>
  request('/api/briefings/generate', aiBriefingSchema, jsonRequest('POST', {}), AI_TIMEOUT_MS);

/** Suggests drafts. Nothing is published or stored. */
export const repurposeContent = (
  input: Omit<RepurposeInput, 'userId'>,
): Promise<RepurposeResult> =>
  request('/api/ai/repurpose', repurposeResultSchema, jsonRequest('POST', input), AI_TIMEOUT_MS);
