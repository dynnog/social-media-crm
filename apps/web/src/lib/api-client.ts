import {
  apiErrorSchema,
  commentThreadSchema,
  connectedAccountSchema,
  feedPageSchema,
  unifiedCommentSchema,
  type CommentThread,
  type ConnectedAccount,
  type FeedPost,
  type FeedSourceType,
  type Page,
  type Platform,
  type UnifiedComment,
} from '@social-crm/core';
import { z } from 'zod';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const TIMEOUT_MS = 15_000;
const FEED_PAGE_SIZE = 10;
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
): Promise<z.output<Schema>> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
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
}

const query = (params: Record<string, string | number | null>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) search.set(key, String(value));
  }
  return search.toString();
};

const accountListSchema = z.object({ items: z.array(connectedAccountSchema) });

export async function fetchAccounts(signal?: AbortSignal): Promise<ConnectedAccount[]> {
  return (await request('/api/accounts', accountListSchema, { signal })).items;
}

export function fetchFeed(
  filters: FeedFilters,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<FeedPost>> {
  const search = query({ ...filters, cursor, limit: FEED_PAGE_SIZE });
  return request(`/api/feed?${search}`, feedPageSchema, { signal });
}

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
  reply: { connectedAccountId: string; body: string },
): Promise<UnifiedComment> {
  return request(`/api/posts/${postId}/replies`, unifiedCommentSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reply),
  });
}
