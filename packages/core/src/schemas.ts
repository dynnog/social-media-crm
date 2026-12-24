import { z } from 'zod';
import { PLAN_FEATURES, TIERS, UPGRADES } from './entitlements.js';
import { OAUTH_PROVIDERS } from './oauth/providers.js';
import {
  ACCOUNT_STATUSES,
  ADAPTER_MODES,
  AI_PROVIDER_NAMES,
  FEED_SOURCE_TYPES,
  MEDIA_TYPES,
  PLATFORMS,
  REPLY_CAPABILITIES,
  SYNC_OUTCOMES,
  SYNC_STATUSES,
  type AccountOverview,
  type Capabilities,
  type CommentThread,
  type ConnectedAccount,
  type ContactDetail,
  type ContactPage,
  type ContactSummary,
  type CrmContact,
  type FeedPage,
  type FeedPost,
  type FeedSelectionResult,
  type LinkedInImportResult,
  type MetricSnapshot,
  type SyncReport,
  type ThreadComment,
  type UnifiedComment,
  type UnifiedPost,
  type UsageOverview,
  type XFollowingImportResult,
} from './types.js';
import { PIPELINE_STAGES, PIPELINE_TRACKS } from './pipeline.js';
import { replyCapabilityFor } from './reply-policy.js';

export const MAX_TAGS = 50;
/** How many contacts can be added to or removed from the feed at once. */
export const MAX_FEED_SELECTION = 200;
/** The most accounts that one import from X reads, because each one costs money. */
export const MAX_X_FOLLOWING = 100;

export const platformSchema = z.enum(PLATFORMS);
export const feedSourceTypeSchema = z.enum(FEED_SOURCE_TYPES);
export const mediaTypeSchema = z.enum(MEDIA_TYPES);
export const replyCapabilitySchema = z.enum(REPLY_CAPABILITIES);
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);
export const pipelineTrackSchema = z.enum(PIPELINE_TRACKS);
export const pipelineStageSchema = z.enum(PIPELINE_STAGES);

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
  // Stricter than for authors, to catch a pasted profile link.
  handle: handleSchema.refine(
    (value) => /^[\p{L}\p{N}._-]+$/u.test(value),
    'Use only letters, numbers, dots, dashes and underscores',
  ),
});

/** Normalizes `" VIP "` to `"vip"`. */
export const tagSchema = z.string().trim().toLowerCase().min(1).max(50);

const uniqueBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

export const crmContactSchema = z.object({
  id,
  userId: id,
  displayName: nonEmpty.max(200),
  notes: z.string().max(10_000),
  tags: z
    .array(tagSchema)
    .max(MAX_TAGS)
    .overwrite((tags) => uniqueBy(tags, (tag) => tag)),
  handles: z
    .array(crmContactHandleSchema)
    .max(50)
    .overwrite((handles) => uniqueBy(handles, ({ platform, handle }) => `${platform}:${handle}`)),
  lastInteractionAt: isoTimestampSchema.nullable(),
  pipelineTrack: pipelineTrackSchema.nullable(),
  pipelineStage: pipelineStageSchema.nullable(),
  nextFollowUpAt: isoTimestampSchema.nullable(),
  nextFollowUpNote: z.string().trim().max(1_000).nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}) satisfies z.ZodType<CrmContact>;

export const contactSummarySchema = crmContactSchema.pick({
  id: true,
  displayName: true,
  tags: true,
  pipelineTrack: true,
  pipelineStage: true,
}) satisfies z.ZodType<ContactSummary>;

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

export const threadCommentSchema = unifiedCommentSchema.extend({
  contact: contactSummarySchema.nullable(),
}) satisfies z.ZodType<ThreadComment>;

const total = z.int().nonnegative();
const count = total.nullable();

export const feedPostSchema = unifiedPostSchema.safeExtend({
  commentCount: total,
  metrics: z.object({ likes: count, shares: count, views: count }).nullable(),
  contact: contactSummarySchema.nullable(),
  unansweredCount: total,
  lastTriagedAt: isoTimestampSchema.nullable(),
}) satisfies z.ZodType<FeedPost>;

export const contactDetailSchema = crmContactSchema.extend({
  recentPosts: z.array(feedPostSchema),
}) satisfies z.ZodType<ContactDetail>;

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

// --- Service results, so clients can check what they receive. ---

const nextCursor = z.string().nullable();

export const feedPageSchema = z.object({
  items: z.array(feedPostSchema),
  nextCursor,
  needsReplyCount: total,
}) satisfies z.ZodType<FeedPage>;

export const contactPageSchema = z.object({
  items: z.array(crmContactSchema),
  nextCursor,
  tags: z.array(tagSchema),
}) satisfies z.ZodType<ContactPage>;

export const feedSelectionResultSchema = z.object({
  added: total,
  removed: total,
  inFeed: total,
}) satisfies z.ZodType<FeedSelectionResult>;

export const linkedInImportResultSchema = z.object({
  imported: total,
  skipped: total,
  overLimit: total,
  invalid: total,
  totalRows: total,
}) satisfies z.ZodType<LinkedInImportResult>;

export const xFollowingImportResultSchema = z.object({
  imported: total,
  skipped: total,
  overLimit: total,
  budgetLimited: z.boolean(),
}) satisfies z.ZodType<XFollowingImportResult>;

export const commentThreadSchema = z.object({
  items: z.array(threadCommentSchema),
  nextCursor,
  unansweredCount: total,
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

export const syncReportSchema = z.object({
  accounts: z.array(
    z.object({
      connectedAccountId: id,
      status: z.enum(SYNC_OUTCOMES),
      newPosts: total,
      newComments: total,
      message: z.string().nullable(),
    }),
  ),
  newPosts: total,
  newComments: total,
  budgetLimited: z.boolean(),
}) satisfies z.ZodType<SyncReport>;

export const capabilitiesSchema = z.object({
  adapterMode: z.enum(ADAPTER_MODES),
  aiProvider: z.enum(AI_PROVIDER_NAMES),
  aiConfigured: z.boolean(),
  briefingScheduleEnabled: z.boolean(),
  oauthEnabled: z.object({ meta: z.boolean(), threads: z.boolean(), x: z.boolean() }),
}) satisfies z.ZodType<Capabilities>;

const quotaStatusSchema = z.object({ limit: total, left: total });

export const usageOverviewSchema = z.object({
  monthEndsAt: isoTimestampSchema,
  x: z.object({
    accounts: z.array(
      z.object({ connectedAccountId: id, spentCents: total, followingImported: z.boolean() }),
    ),
    capCents: total,
    watched: total,
    watchedLimit: total,
    replyLinksAllowed: z.boolean(),
  }),
  connectedAccounts: z.object({ limit: count, used: total }),
  contacts: z.object({ limit: count, used: total }),
  watchedContacts: z.object({ limit: count, used: total }),
  manualBriefings: quotaStatusSchema,
  aiDrafts: quotaStatusSchema,
}) satisfies z.ZodType<UsageOverview>;

/** Body of every failed HTTP response. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    /** Present when the reply has to be made on the platform itself. */
    externalUrl: webUrl.optional(),
    manualReplyUrl: webUrl.optional(),
    /** Present when a handle already belongs to another contact. */
    conflict: z
      .object({
        platform: platformSchema,
        handle: z.string(),
        contactId: id,
        contactName: z.string(),
      })
      .optional(),
    /** Present when the user's plan does not include it. */
    upgrade: z
      .object({
        feature: z.enum(PLAN_FEATURES),
        tier: z.enum(TIERS),
        upgradeTo: z.array(z.enum(UPGRADES)),
      })
      .optional(),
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

export const getUsageInputSchema = z.object({ userId: id });
export type GetUsageInput = z.input<typeof getUsageInputSchema>;

export const listFeedInputSchema = z.object({
  userId: id,
  platforms: z.array(platformSchema).min(1).optional(),
  connectedAccountIds: z.array(id).min(1).optional(),
  feedSourceTypes: z.array(feedSourceTypeSchema).min(1).optional(),
  /** Only posts by one of this contact's handles. */
  contactId: id.optional(),
  /** Only posts with an `unansweredCount` above 0. */
  needsReply: z.boolean().default(false),
  /** Only posts from this many days up to now. */
  sinceDays: z.int().min(1).max(365).optional(),
  ...pageInput,
});
export type ListFeedInput = z.input<typeof listFeedInputSchema>;

export const triagePostInputSchema = z.object({ userId: id, postId: id });
export type TriagePostInput = z.input<typeof triagePostInputSchema>;

export const getPostInputSchema = z.object({ userId: id, postId: id });
export type GetPostInput = z.input<typeof getPostInputSchema>;

export const listCommentsInputSchema = z.object({ userId: id, postId: id, ...pageInput });
export type ListCommentsInput = z.input<typeof listCommentsInputSchema>;

export const listUnansweredInputSchema = z.object({
  userId: id,
  postId: id,
  limit: pageInput.limit,
});
export type ListUnansweredInput = z.input<typeof listUnansweredInputSchema>;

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

/** Any ISO 8601 time with a time zone, normalized to the form used everywhere else. */
const timestampInput = z.iso
  .datetime({ offset: true })
  .refine((value) => Date.parse(value) >= 0, 'Use a time after 1970')
  .transform((value) => new Date(value).toISOString());

/** The rules between these fields depend on what is stored, so the service checks them. */
const planInput = {
  /** `null` takes the contact out of its pipeline, which also clears the stage. */
  pipelineTrack: pipelineTrackSchema.nullish(),
  /** Must belong to the track. Left out, a new track starts at its first stage. */
  pipelineStage: pipelineStageSchema.nullish(),
  /** `null` cancels the follow-up, which also clears the note. */
  nextFollowUpAt: timestampInput.nullish(),
  /** Needs a `nextFollowUpAt`. */
  nextFollowUpNote: crmContactSchema.shape.nextFollowUpNote.optional(),
};

export const createContactInputSchema = z.object({
  userId: id,
  displayName: crmContactSchema.shape.displayName,
  notes: crmContactSchema.shape.notes.default(''),
  tags: crmContactSchema.shape.tags.default([]),
  handles: crmContactSchema.shape.handles.default([]),
  ...planInput,
});
export type CreateContactInput = z.input<typeof createContactInputSchema>;

export const contactRefSchema = z.object({ userId: id, contactId: id });
export type ContactRef = z.input<typeof contactRefSchema>;

export const getContactInputSchema = contactRefSchema.extend({
  /** Only posts on these platforms. All, if left out. */
  postPlatforms: z.array(platformSchema).optional(),
});
export type GetContactInput = z.input<typeof getContactInputSchema>;

/** Fields left out stay as they are. `handles` and `tags` replace the whole list. */
export const updateContactInputSchema = contactRefSchema.extend({
  displayName: crmContactSchema.shape.displayName.optional(),
  notes: crmContactSchema.shape.notes.optional(),
  tags: crmContactSchema.shape.tags.optional(),
  handles: crmContactSchema.shape.handles.optional(),
  /** `null` clears it. */
  lastInteractionAt: timestampInput.nullish(),
  ...planInput,
});
export type UpdateContactInput = z.input<typeof updateContactInputSchema>;

export const recordInteractionInputSchema = contactRefSchema.extend({
  /** When it happened. Now, if left out. */
  timestamp: timestampInput.optional(),
});
export type RecordInteractionInput = z.input<typeof recordInteractionInputSchema>;

export const findContactByHandleInputSchema = z.object({
  userId: id,
  platform: platformSchema,
  handle: handleSchema,
});
export type FindContactByHandleInput = z.input<typeof findContactByHandleInputSchema>;

export const listContactsInputSchema = z.object({
  userId: id,
  /** Looked for in names, notes and handles, ignoring case. */
  search: z.string().trim().max(200).optional(),
  /**
   * False leaves the notes out of the search. For callers who may not read them, because
   * searching for a word also reveals whether it is there.
   */
  searchNotes: z.boolean().default(true),
  /** Only looks at handles on these platforms, for the same reason. All, if left out. */
  searchHandlesOn: z.array(platformSchema).optional(),
  tag: tagSchema.optional(),
  /** Only contacts without an interaction for this many days, longest first. */
  staleDays: z.int().min(1).max(3_650).optional(),
  pipelineTrack: pipelineTrackSchema.optional(),
  /** Must belong to the track, if that is given too. */
  pipelineStage: pipelineStageSchema.optional(),
  /** Only contacts whose follow-up time has come, earliest first. */
  followUpDue: z.boolean().default(false),
  ...pageInput,
});
export type ListContactsInput = z.input<typeof listContactsInputSchema>;

export const setFeedSelectionInputSchema = z
  .object({
    userId: id,
    /** Contacts whose posts sync should read, and those whose posts it should not. */
    includeIds: z.array(id).default([]),
    excludeIds: z.array(id).default([]),
  })
  .refine(
    ({ includeIds, excludeIds }) => includeIds.length + excludeIds.length <= MAX_FEED_SELECTION,
    `Change at most ${MAX_FEED_SELECTION} contacts at once`,
  )
  .refine(
    ({ includeIds, excludeIds }) => !includeIds.some((contactId) => excludeIds.includes(contactId)),
    'A contact cannot be both in includeIds and in excludeIds',
  );
export type SetFeedSelectionInput = z.input<typeof setFeedSelectionInputSchema>;

/** `parseLinkedInConnections` has the rules for what is in it. */
export const importLinkedInCsvInputSchema = z.object({ userId: id, csv: z.string().min(1) });
export type ImportLinkedInCsvInput = z.input<typeof importLinkedInCsvInputSchema>;

export const importXFollowingInputSchema = z.object({
  userId: id,
  /** Whose followed accounts to import. Has to be an X account. */
  connectedAccountId: id,
  limit: z.int().min(1).max(MAX_X_FOLLOWING).default(50),
  /** Also shows their posts in the feed, which every sync then pays for. */
  addToFeed: z.boolean().default(false),
});
export type ImportXFollowingInput = z.input<typeof importXFollowingInputSchema>;
