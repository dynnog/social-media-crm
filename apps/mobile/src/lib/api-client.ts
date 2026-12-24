import {
  accountOverviewSchema,
  aiBriefingSchema,
  apiErrorSchema,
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
  mcpConsentSchema,
  repurposeResultSchema,
  syncReportSchema,
  unifiedCommentSchema,
  usageOverviewSchema,
  type AccountOverview,
  type AiBriefing,
  type BillingStatus,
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
  type McpConsent,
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
} from '@social-crm/core/client';
import { z } from 'zod';
import { getAccessToken, needsLogin, renewAccessToken } from './auth';
import { getSettings } from './settings';

const TIMEOUT_MS = 15_000;
/** Threads prepares a reply for up to half a minute before it is published. */
const REPLY_TIMEOUT_MS = 90_000;
/** A first sync can make dozens of requests. */
const SYNC_TIMEOUT_MS = 300_000;
/** The API itself gives up on the AI provider after two minutes. */
const AI_TIMEOUT_MS = 150_000;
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

interface RequestOptions {
  method?: 'POST' | 'PATCH';
  body?: object;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

async function request<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  { method, body, headers, signal, timeoutMs = TIMEOUT_MS }: RequestOptions = {},
): Promise<z.output<Schema>> {
  const { baseUrl, token: installationToken } = getSettings();
  // React Native has neither AbortSignal.timeout() nor AbortSignal.any().
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);

  let response: Response;
  let content: unknown;
  try {
    const send = (token: string | null) =>
      fetch(`${baseUrl}${path}`, {
        method: method ?? 'GET',
        headers: {
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body && { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body && { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    const token = needsLogin() ? await getAccessToken() : installationToken;
    response = await send(token);
    if (response.status === 401 && needsLogin() && token) {
      // Refused before anything was done, so this can be sent again, whatever it is.
      const renewed = await renewAccessToken();
      if (renewed) response = await send(renewed);
    }
    content = await response.json().catch(() => null);
    // Cut off while reading: what arrived says nothing.
    if (controller.signal.aborted) throw new Error('Aborted');
  } catch (error) {
    // Cancelled by the caller, for example because the filters changed.
    if (signal?.aborted) throw error;
    throw new ApiError(
      `Can't reach the API at ${baseUrl}. Check that it is running, and its address in Settings.`,
      'UNREACHABLE',
      null,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }

  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(content);
    if (parsed.success) {
      const { message, code } = parsed.data.error;
      throw new ApiError(message, code, response.status);
    }
    throw new ApiError(`The API returned an error (${response.status}).`, 'UNKNOWN', response.status);
  }
  const parsed = schema.safeParse(content);
  if (!parsed.success) {
    throw new ApiError(
      'The API sent a response this app does not understand.',
      'BAD_RESPONSE',
      response.status,
    );
  }
  return parsed.data;
}

const post = <Schema extends z.ZodType>(path: string, schema: Schema, body: object = {}, timeoutMs?: number) =>
  request(path, schema, { method: 'POST', body, ...(timeoutMs && { timeoutMs }) });

export const fetchBilling = (signal?: AbortSignal): Promise<BillingStatus> =>
  request('/api/billing/status', billingStatusSchema, { signal });

export const fetchMcpConsent = (signal?: AbortSignal): Promise<McpConsent> =>
  request('/api/mcp/consent', mcpConsentSchema, { signal });
/** With the version that the user was shown, or `null` to take their consent back. */
export const setMcpConsent = (version: string | null): Promise<McpConsent> =>
  post(
    '/api/mcp/consent',
    mcpConsentSchema,
    version === null ? { granted: false } : { granted: true, version },
  );

const query = (params: Record<string, string | number | true | null>): string =>
  Object.entries(params)
    .flatMap(([key, value]) => (value === null ? [] : `${key}=${encodeURIComponent(String(value))}`))
    .join('&');

export interface FeedFilters {
  platform: Platform | null;
  feedSourceType: FeedSourceType | null;
  /** Only posts with comments that are waiting for an answer. */
  needsReply: true | null;
  /** Only posts from this many days up to now. */
  sinceDays: number | null;
}

export interface ContactFilters {
  search: string;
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

/** Whether the API answers and accepts the token, and what it is set up for. */
export async function checkConnection(signal?: AbortSignal): Promise<Capabilities> {
  await request('/health', z.object({ status: z.literal('ok') }), { signal });
  return request('/api/config/capabilities', capabilitiesSchema, { signal });
}

export const fetchUsage = (signal?: AbortSignal): Promise<UsageOverview> =>
  request('/api/usage', usageOverviewSchema, { signal });

export const syncNow = (): Promise<SyncReport> => post('/api/sync', syncReportSchema, {}, SYNC_TIMEOUT_MS);

const accountListSchema = z.object({ items: z.array(accountOverviewSchema) });

export async function fetchAccounts(signal?: AbortSignal): Promise<AccountOverview[]> {
  return (await request('/api/accounts', accountListSchema, { signal })).items;
}

export const fetchFeed = (
  filters: Partial<FeedFilters>,
  limit: number,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<FeedPage> =>
  request(`/api/feed?${query({ ...filters, cursor, limit })}`, feedPageSchema, { signal });

export const fetchComments = (
  postId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<CommentThread> =>
  request(
    `/api/posts/${encodeURIComponent(postId)}/comments?${query({ cursor, limit: COMMENTS_PAGE_SIZE })}`,
    commentThreadSchema,
    { signal },
  );

/** Marks the post's comments as handled, without a reply. */
export const triagePost = (postId: string): Promise<FeedPost> =>
  post(`/api/posts/${encodeURIComponent(postId)}/triage`, feedPostSchema);

export const sendReply = (
  postId: string,
  reply: { connectedAccountId: string; parentCommentId: string | null; body: string },
  /** Reuse it to retry the same reply: the API then never posts it twice. */
  idempotencyKey: string,
): Promise<UnifiedComment> =>
  request(`/api/posts/${encodeURIComponent(postId)}/replies`, unifiedCommentSchema, {
    method: 'POST',
    body: reply,
    headers: { 'idempotency-key': idempotencyKey },
    timeoutMs: REPLY_TIMEOUT_MS,
  });

export const fetchContacts = (
  { search, ...filters }: ContactFilters,
  limit: number,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ContactPage> =>
  request(`/api/contacts?${query({ q: search || null, ...filters, cursor, limit })}`, contactPageSchema, {
    signal,
  });

export const fetchContact = (contactId: string, signal?: AbortSignal): Promise<ContactDetail> =>
  request(`/api/contacts/${encodeURIComponent(contactId)}`, contactDetailSchema, { signal });

export const createContact = (values: ContactValues): Promise<CrmContact> =>
  post('/api/contacts', crmContactSchema, values);

/** Fields left out stay as they are. */
export const updateContact = (contactId: string, values: Partial<ContactValues>): Promise<CrmContact> =>
  request(`/api/contacts/${encodeURIComponent(contactId)}`, crmContactSchema, { method: 'PATCH', body: values });

/** Notes that the user has just been in touch with the contact. */
export const recordInteraction = (contactId: string): Promise<CrmContact> =>
  post(`/api/contacts/${encodeURIComponent(contactId)}/interactions`, crmContactSchema);

/** Notes the interaction and clears the follow-up. */
export const completeFollowUp = (contactId: string): Promise<CrmContact> =>
  post(`/api/contacts/${encodeURIComponent(contactId)}/follow-up/complete`, crmContactSchema);

export type FeedSelection = Required<Omit<SetFeedSelectionInput, 'userId'>>;

/** Chooses whose posts the next syncs read. */
export const setFeedSelection = (selection: FeedSelection): Promise<FeedSelectionResult> =>
  post('/api/contacts/feed-selection', feedSelectionResultSchema, selection);

export const fetchBriefings = (cursor: string | null, signal?: AbortSignal): Promise<Page<AiBriefing>> =>
  request(`/api/briefings?${query({ cursor, limit: BRIEFINGS_PAGE_SIZE })}`, briefingPageSchema, {
    signal,
  });

export const generateBriefing = (): Promise<AiBriefing> =>
  post('/api/briefings/generate', aiBriefingSchema, {}, AI_TIMEOUT_MS);

/** Suggests drafts. Nothing is published or stored. */
export const repurposeContent = (input: Omit<RepurposeInput, 'userId'>): Promise<RepurposeResult> =>
  post('/api/ai/repurpose', repurposeResultSchema, input, AI_TIMEOUT_MS);
