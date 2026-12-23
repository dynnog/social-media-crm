import { z } from 'zod';
import {
  contactSummarySchema,
  isoTimestampSchema,
  pipelineStageSchema,
  pipelineTrackSchema,
  platformSchema,
} from '../schemas.js';
import { AI_PROVIDER_NAMES, type Page } from '../types.js';

const id = z.uuid();
const total = z.int().nonnegative();
/** Names an item of the context, so that a briefing can point at it. */
const ref = z.string().min(1).max(60);

const contactInContextSchema = z.object({ ref, contact: contactSummarySchema });

/** Averages of likes, comments and shares per post. */
const engagementSchema = z.object({ posts: total, average: z.number().nonnegative() });

/**
 * What a briefing is based on: facts from the database, gathered without any AI. It is
 * stored with the briefing, so an old one still shows the numbers it was written from.
 */
export const briefingContextSchema = z.object({
  /** `null` if nothing was ever synced. */
  lastSyncedAt: isoTimestampSchema.nullable(),
  accountCount: total,
  unanswered: z.object({
    commentCount: total,
    postCount: total,
    /** The newest ones. */
    comments: z.array(
      z.object({
        ref,
        postId: id,
        platform: platformSchema,
        postExcerpt: z.string(),
        excerpt: z.string(),
        authorHandle: z.string(),
        authorDisplayName: z.string(),
        contact: contactSummarySchema.nullable(),
        publishedAt: isoTimestampSchema,
      }),
    ),
  }),
  followUps: z.object({
    dueCount: total,
    /** The longest due. */
    due: z.array(
      contactInContextSchema.extend({
        nextFollowUpAt: isoTimestampSchema,
        nextFollowUpNote: z.string().nullable(),
      }),
    ),
  }),
  /** In a pipeline, not at its last stage, and without an interaction for a while. */
  stalled: z.array(contactInContextSchema.extend({ quietDays: total })),
  /** VIP and watchlist contacts without an interaction for a while. */
  outOfTouch: z.array(contactInContextSchema.extend({ quietDays: total })),
  pipeline: z.array(
    z.object({ track: pipelineTrackSchema, stage: pipelineStageSchema, count: total }),
  ),
  performance: z.array(
    z.object({
      /** The platform's name. */
      ref,
      platform: platformSchema,
      recent: engagementSchema,
      /** The posts before the recent ones. `null` if there are none to compare with. */
      baseline: engagementSchema.nullable(),
      /** `null` if there is no baseline, or it had no engagement at all. */
      changePercent: z.int().nullable(),
      topPost: z.object({
        postId: id,
        excerpt: z.string(),
        engagement: total,
        views: total.nullable(),
        publishedAt: isoTimestampSchema,
        externalUrl: z.url({ protocol: /^https?$/ }),
      }),
    }),
  ),
});
export type BriefingContext = z.output<typeof briefingContextSchema>;
/** How the latest posts on a platform did, compared with those before them. */
export type PlatformPerformance = BriefingContext['performance'][number];

const text = (max: number) => z.string().trim().min(1).max(max);

const noteSchema = z.object({
  /** The item of the context that this is about. */
  ref,
  title: text(200),
  detail: text(1_000),
});
export type BriefingNote = z.output<typeof noteSchema>;

const notes = z.array(noteSchema).max(20);

/** What an `AiProvider` writes about a context. Plain text, never markup. */
export const briefingContentSchema = z.object({
  summary: text(3_000),
  /** About unanswered comments. */
  priorityActions: notes,
  /** About follow-ups, stalled pipelines and contacts who are out of touch. */
  relationshipNudges: notes,
  /** About platforms. */
  performanceHighlights: notes,
});
export type BriefingContent = z.output<typeof briefingContentSchema>;

/**
 * Drops notes about anything that is not in that part of the context, and repeats, so
 * that a briefing never shows something the provider made up as a fact.
 */
export function groundBriefing(context: BriefingContext, content: BriefingContent): BriefingContent {
  const keep = (items: readonly BriefingNote[], known: readonly { ref: string }[]) => {
    const left = new Set(known.map((item) => item.ref));
    return items.filter((item) => left.delete(item.ref));
  };
  return {
    summary: content.summary,
    priorityActions: keep(content.priorityActions, context.unanswered.comments),
    relationshipNudges: keep(content.relationshipNudges, [
      ...context.followUps.due,
      ...context.stalled,
      ...context.outOfTouch,
    ]),
    performanceHighlights: keep(content.performanceHighlights, context.performance),
  };
}

/** There is at most one `scheduled_morning` briefing for each user and day. */
export const BRIEFING_KINDS = ['on_demand', 'scheduled_morning'] as const;
export type BriefingKind = (typeof BRIEFING_KINDS)[number];

export const aiBriefingSchema = z.object({
  id,
  userId: id,
  kind: z.enum(BRIEFING_KINDS),
  /** The user's calendar day, in the configured time zone. */
  briefingDate: z.iso.date(),
  provider: z.enum(AI_PROVIDER_NAMES),
  model: z.string().min(1),
  content: briefingContentSchema,
  context: briefingContextSchema,
  createdAt: isoTimestampSchema,
});
export type AiBriefing = z.output<typeof aiBriefingSchema>;

export const briefingPageSchema = z.object({
  items: z.array(aiBriefingSchema),
  nextCursor: z.string().nullable(),
}) satisfies z.ZodType<Page<AiBriefing>>;

export const latestBriefingSchema = z.object({ briefing: aiBriefingSchema.nullable() });

// --- Service inputs ---

export const generateBriefingInputSchema = z.object({ userId: id });
export type GenerateBriefingInput = z.input<typeof generateBriefingInputSchema>;

export const getPerformanceInputSchema = z.object({ userId: id });
export type GetPerformanceInput = z.input<typeof getPerformanceInputSchema>;

export const listBriefingsInputSchema = z.object({
  userId: id,
  limit: z.int().min(1).max(50).default(10),
  cursor: z.string().min(1).nullish(),
});
export type ListBriefingsInput = z.input<typeof listBriefingsInputSchema>;
