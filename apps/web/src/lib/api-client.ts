import {
  accountOverviewSchema,
  aiBriefingSchema,
  apiErrorSchema,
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
  repurposeResultSchema,
  syncReportSchema,
  unifiedCommentSchema,
  usageOverviewSchema,
  xFollowingImportResultSchema,
  type AccountOverview,
  type AiBriefing,
  type Capabilities,
  type CommentThread,
  type ContactDetail,
  type ContactPage,
  type CrmContact,
  type CrmContactHandle,
  type FeedPage,
  type FeedPost,
  type FeedSelectionResult,
  type FeedSourceType,
  type ImportXFollowingInput,
  type LinkedInImportResult,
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
    response = await fetch(`${API_URL}${path}`, {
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

const accountListSchema = z.object({ items: z.array(accountOverviewSchema) });

/** Leads to the platform's login page and back to this app. A link, not a request. */
export const loginUrl = (provider: OAuthProviderName): string =>
  `${API_URL}/api/oauth/${provider}/start`;

export const fetchCapabilities = (signal?: AbortSignal): Promise<Capabilities> =>
  request('/api/config/capabilities', capabilitiesSchema, { signal });

export const fetchUsage = (signal?: AbortSignal): Promise<UsageOverview> =>
  request('/api/usage', usageOverviewSchema, { signal });

const jsonRequest = (method: 'POST' | 'PATCH', body: object): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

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
  request(`/api/contacts/${contactId}`, crmContactSchema, jsonRequest('PATCH', values));

export const deleteContact = (contactId: string): Promise<null> =>
  request(`/api/contacts/${contactId}`, z.null(), { method: 'DELETE' });

/** Notes that the user has just been in touch with the contact. */
export const recordInteraction = (contactId: string): Promise<CrmContact> =>
  request(`/api/contacts/${contactId}/interactions`, crmContactSchema, jsonRequest('POST', {}));

/** Notes the interaction and clears the follow-up. */
export const completeFollowUp = (contactId: string): Promise<CrmContact> =>
  request(
    `/api/contacts/${contactId}/follow-up/complete`,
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
  request(`/api/posts/${postId}/triage`, feedPostSchema, jsonRequest('POST', {}));

export function fetchComments(
  postId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<CommentThread> {
  const search = query({ cursor, limit: COMMENTS_PAGE_SIZE });
  return request(`/api/posts/${postId}/comments?${search}`, commentThreadSchema, { signal });
}

export function sendReply(
  postId: string,
  reply: { connectedAccountId: string; parentCommentId: string | null; body: string },
  /** Reuse it to retry the same reply: the API then never posts it twice. */
  idempotencyKey: string,
): Promise<UnifiedComment> {
  return request(
    `/api/posts/${postId}/replies`,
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
