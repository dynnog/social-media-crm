import { z } from 'zod';
import {
  ACCOUNT_STATUSES,
  FEED_SOURCE_TYPES,
  MEDIA_TYPES,
  META_PLATFORMS,
  PLATFORMS,
  REPLY_CAPABILITIES,
  type AiBriefing,
  type ConnectedAccount,
  type CrmContact,
  type FeedSourceType,
  type MetricSnapshot,
  type Platform,
  type UnifiedComment,
  type UnifiedPost,
} from './types.js';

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

/** Meta's official APIs expose watchlist (Business Discovery) posts read-only. */
export function isMetaWatchlist(platform: Platform, source: FeedSourceType): boolean {
  return source === 'watchlist' && META_PLATFORMS.some((meta) => meta === platform);
}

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
      !isMetaWatchlist(post.platform, post.feedSourceType),
    { path: ['replyCapability'], message: 'Meta watchlist posts must be deep_link_only' },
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

// --- Service inputs. Plain JSON in, so REST routes and MCP tools can share them. ---

const pageInput = {
  limit: z.int().min(1).max(100).default(25),
  cursor: z.string().min(1).nullish(),
};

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
});
export type ReplyInput = z.input<typeof replyInputSchema>;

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
