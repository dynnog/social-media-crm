import { z } from 'zod';
import { OAUTH_PROVIDERS } from './oauth/providers.js';
import {
  ACCOUNT_STATUSES,
  ADAPTER_MODES,
  FEED_SOURCE_TYPES,
  MEDIA_TYPES,
  PLATFORMS,
  REPLY_CAPABILITIES,
  SYNC_STATUSES,
  type AccountOverview,
  type AiBriefing,
  type Capabilities,
  type CommentThread,
  type ConnectedAccount,
  type CrmContact,
  type FeedPost,
  type MetricSnapshot,
  type Page,
  type SyncReport,
  type UnifiedComment,
  type UnifiedPost,
} from './types.js';
import { replyCapabilityFor } from './reply-policy.js';

export const platformSchema = z.enum(PLATFORMS);
export const feedSourceTypeSchema = z.enum(FEED_SOURCE_TYPES);
export const mediaTypeSchema = z.enum(MEDIA_TYPES);
export const replyCapabilitySchema = z.enum(REPLY_CAPABILITIES);
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);

const id = z.uuid();
const nonEmpty = z.string().trim().min(1);
/** http(s) only: clients render these as links, so `javascript:` must never pass. */
const webUrl = z.url({ protocol: /^https?$/ });
export const isoTimestampSchema = z.iso.datetime({ precision: 3 });

/** Normalizes `" @SomeOne "` to `"someone"`. */
export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .overwrite((value) => value.replace(/^@/, ''))
  .refine((value) => /^[^\s@]{1,100}$/.test(value), 'Invalid handle');

export const connectedAccountSchema = z.object({
  id,
  userId: id,
  platform: platformSchema,
  platformAccountId: nonEmpty,
  handle: handleSchema,
  displayName: nonEmpty,
  status: accountStatusSchema,
  tokenExpiresAt: isoTimestampSchema.nullable(),
}) satisfies z.ZodType<ConnectedAccount>;

export const crmContactHandleSchema = z.object({
  platform: platformSchema,
  handle: handleSchema,
});

export const crmContactSchema = z.object({
  id,
  userId: id,
  displayName: nonEmpty.max(200),
  notes: z.string().max(10_000),
  tags: z.array(nonEmpty.max(50)).max(50),
  handles: z.array(crmContactHandleSchema).max(50),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}) satisfies z.ZodType<CrmContact>;

export const unifiedPostSchema = z
  .object({
    id,
    connectedAccountId: id,
    platform: platformSchema,
    platformPostId: nonEmpty,
    feedSourceType: feedSourceTypeSchema,
    replyCapability: replyCapabilitySchema,
    externalUrl: webUrl,
    mediaType: mediaTypeSchema,
    mediaUrls: z.array(webUrl),
    title: z.string().nullable(),
    body: z.string(),
    authorHandle: handleSchema,
    authorDisplayName: nonEmpty,
    publishedAt: isoTimestampSchema,
  })
  .refine(
    (post) =>
      post.replyCapability === 'deep_link_only' ||
      replyCapabilityFor(post.feedSourceType) === 'inline_api',
    { path: ['replyCapability'], message: 'Watchlist posts must be deep_link_only' },
  ) satisfies z.ZodType<UnifiedPost>;

export const unifiedCommentSchema = z.object({
  id,
  postId: id,
  parentCommentId: id.nullable(),
  platform: platformSchema,
  platformCommentId: nonEmpty,
  body: nonEmpty,
  authorHandle: handleSchema,
  authorDisplayName: nonEmpty,
  isOwn: z.boolean(),
  publishedAt: isoTimestampSchema,
}) satisfies z.ZodType<UnifiedComment>;

const count = z.int().nonnegative().nullable();

export const feedPostSchema = unifiedPostSchema.safeExtend({
  commentCount: z.int().nonnegative(),
  metrics: z.object({ likes: count, shares: count, views: count }).nullable(),
}) satisfies z.ZodType<FeedPost>;

export const metricSnapshotSchema = z.object({
  id,
  connectedAccountId: id,
  postId: id.nullable(),
  capturedAt: isoTimestampSchema,
  likes: count,
  comments: count,
  shares: count,
  views: count,
  followers: count,
}) satisfies z.ZodType<MetricSnapshot>;

export const aiBriefingSchema = z
  .object({
    id,
    userId: id,
    periodStart: isoTimestampSchema,
    periodEnd: isoTimestampSchema,
    summary: nonEmpty,
    highlights: z.array(z.object({ text: nonEmpty, postId: id.nullable() })),
    model: nonEmpty,
    createdAt: isoTimestampSchema,
  })
  .refine((briefing) => briefing.periodStart <= briefing.periodEnd, {
    path: ['periodEnd'],
    message: 'periodEnd must not be before periodStart',
  }) satisfies z.ZodType<AiBriefing>;

// --- Service results, so clients can check what they receive. ---

const nextCursor = z.string().nullable();

export const feedPageSchema = z.object({
  items: z.array(feedPostSchema),
  nextCursor,
}) satisfies z.ZodType<Page<FeedPost>>;

export const commentThreadSchema = z.object({
  items: z.array(unifiedCommentSchema),
  nextCursor,
  reply: z.object({
    capability: replyCapabilitySchema,
    connectedAccountId: id,
    externalUrl: webUrl,
    manualReplyUrl: webUrl,
  }),
}) satisfies z.ZodType<CommentThread>;

const syncStatusSchema = z.enum(SYNC_STATUSES);

export const accountOverviewSchema = connectedAccountSchema.extend({
  lastSync: z.object({ at: isoTimestampSchema, status: syncStatusSchema }).nullable(),
}) satisfies z.ZodType<AccountOverview>;

const newItems = z.int().nonnegative();

export const syncReportSchema = z.object({
  accounts: z.array(
    z.object({
      connectedAccountId: id,
      status: syncStatusSchema,
      newPosts: newItems,
      newComments: newItems,
      message: z.string().nullable(),
    }),
  ),
  newPosts: newItems,
  newComments: newItems,
  budgetLimited: z.boolean(),
}) satisfies z.ZodType<SyncReport>;

export const capabilitiesSchema = z.object({
  adapterMode: z.enum(ADAPTER_MODES),
  oauthEnabled: z.object({ meta: z.boolean(), threads: z.boolean(), x: z.boolean() }),
}) satisfies z.ZodType<Capabilities>;

/** Body of every failed HTTP response. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    /** Present when the reply has to be made on the platform itself. */
    externalUrl: webUrl.optional(),
    manualReplyUrl: webUrl.optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

// --- Service inputs. Plain JSON in, so REST routes and MCP tools can share them. ---

const pageInput = {
  limit: z.int().min(1).max(100).default(25),
  cursor: z.string().min(1).nullish(),
};

export const listAccountsInputSchema = z.object({ userId: id });
export type ListAccountsInput = z.input<typeof listAccountsInputSchema>;

export const listFeedInputSchema = z.object({
  userId: id,
  platforms: z.array(platformSchema).min(1).optional(),
  connectedAccountIds: z.array(id).min(1).optional(),
  feedSourceTypes: z.array(feedSourceTypeSchema).min(1).optional(),
  ...pageInput,
});
export type ListFeedInput = z.input<typeof listFeedInputSchema>;

export const listCommentsInputSchema = z.object({ userId: id, postId: id, ...pageInput });
export type ListCommentsInput = z.input<typeof listCommentsInputSchema>;

export const replyInputSchema = z.object({
  userId: id,
  /** The account the reply is sent from. */
  connectedAccountId: id,
  postId: id,
  /** Set to answer a specific comment instead of the post itself. */
  parentCommentId: id.nullish(),
  body: nonEmpty.max(10_000),
  /**
   * Identifies one intended reply. Repeating a call with the same key never posts
   * twice. Generated if left out, in which case a retry counts as a new reply.
   */
  idempotencyKey: z
    .string()
    .regex(/^[!-~]{1,200}$/, 'Use 1 to 200 printable characters without spaces')
    .optional(),
});
export type ReplyInput = z.input<typeof replyInputSchema>;

export const syncInputSchema = z.object({
  userId: id,
  /** Leave out to sync every account. */
  connectedAccountId: id.nullish(),
});
export type SyncInput = z.input<typeof syncInputSchema>;

export const startOAuthInputSchema = z.object({ userId: id, provider: z.enum(OAUTH_PROVIDERS) });
export type StartOAuthInput = z.input<typeof startOAuthInputSchema>;

export const completeOAuthInputSchema = startOAuthInputSchema.extend({
  /** Missing if the user declined. */
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
});
export type CompleteOAuthInput = z.input<typeof completeOAuthInputSchema>;

export const createContactInputSchema = z.object({
  userId: id,
  displayName: crmContactSchema.shape.displayName,
  notes: crmContactSchema.shape.notes.default(''),
  tags: crmContactSchema.shape.tags.default([]),
  handles: crmContactSchema.shape.handles.default([]),
});
export type CreateContactInput = z.input<typeof createContactInputSchema>;

export const getContactInputSchema = z.object({ userId: id, contactId: id });
export type GetContactInput = z.input<typeof getContactInputSchema>;

export const findContactByHandleInputSchema = z.object({
  userId: id,
  platform: platformSchema,
  handle: handleSchema,
});
export type FindContactByHandleInput = z.input<typeof findContactByHandleInputSchema>;

export const listContactsInputSchema = z.object({ userId: id, ...pageInput });
export type ListContactsInput = z.input<typeof listContactsInputSchema>;
