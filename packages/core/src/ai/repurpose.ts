import { z } from 'zod';
import { platformSchema } from '../schemas.js';
import type { PostMetrics } from '../types.js';

/** Platforms that drafts can be written for. */
export const REPURPOSE_TARGETS = ['x', 'instagram', 'threads', 'facebook'] as const;
export type RepurposeTarget = (typeof REPURPOSE_TARGETS)[number];

/** Where pasted content comes from. */
export const SOURCE_PLATFORMS = [
  'youtube',
  'instagram',
  'facebook',
  'threads',
  'x',
  'other',
] as const;
export type SourcePlatform = (typeof SOURCE_PLATFORMS)[number];

/** Longest post, in characters as each platform counts them. */
export const POST_LIMITS: Record<RepurposeTarget, number> = {
  x: 280,
  threads: 500,
  instagram: 2_200,
  facebook: 63_206,
};

/** Keeps a careless paste from using up AI credits. */
export const MAX_SOURCE_CHARACTERS = 40_000;

const X_LINK_LENGTH = 23;
const LINK = /https?:\/\/\S+/gi;
/**
 * One emoji as a reader sees it: a flag, or a picture with its skin tone, and with others
 * joined to it. A pattern, because React Native has no `Intl.Segmenter`.
 */
const EMOJI =
  /(?:\p{Regional_Indicator}{1,2}|\p{Extended_Pictographic})(?:[\p{M}\p{Emoji_Modifier}\u200c\u{e0020}-\u{e007f}]|\u200d\p{Extended_Pictographic}?)*/gu;

/** X counts most Latin text as 1 per character, and everything else as 2. */
const xWeight = (character: string): number => {
  const code = character.codePointAt(0) ?? 0;
  const isLight =
    code <= 4_351 ||
    (code >= 8_192 && code <= 8_205) ||
    (code >= 8_208 && code <= 8_223) ||
    (code >= 8_242 && code <= 8_247);
  return isLight ? 1 : 2;
};

/** The length of a post as its platform counts it. */
export function countCharacters(platform: RepurposeTarget, text: string): number {
  const normalized = text.normalize('NFC');
  if (platform !== 'x' && platform !== 'threads') return [...normalized].length;
  const links = platform === 'x' ? (normalized.match(LINK)?.length ?? 0) : 0;
  const rest = platform === 'x' ? normalized.replace(LINK, '') : normalized;
  let length = links * X_LINK_LENGTH;
  // Threads counts the bytes of an emoji, X counts any emoji as 2.
  for (const [emoji] of rest.matchAll(EMOJI)) {
    length += platform === 'x' ? 2 : new TextEncoder().encode(emoji).length;
  }
  for (const character of rest.replace(EMOJI, '')) {
    length += platform === 'x' ? xWeight(character) : 1;
  }
  return length;
}

const text = (max: number) => z.string().trim().min(1).max(max);

/** What an `AiProvider` writes for one platform. */
export const generatedDraftSchema = z.object({
  platform: z.enum(REPURPOSE_TARGETS),
  /** The opening line. */
  hook: text(1_000),
  body: text(10_000),
  hashtags: z.array(z.string().max(100)).max(30),
  suggestedCta: z.string().trim().max(500),
});
export type GeneratedDraft = z.output<typeof generatedDraftSchema>;

/** A suggestion to edit and post by hand. Nothing here can publish it. */
export const repurposeDraftSchema = generatedDraftSchema.extend({
  /** Everything together, ready to copy. */
  text: z.string(),
  /** Of `text`, as the platform counts. */
  characterCount: z.int().nonnegative(),
  characterLimit: z.int().positive(),
  withinPlatformLimit: z.boolean(),
});
export type RepurposeDraft = z.output<typeof repurposeDraftSchema>;

export const repurposeResultSchema = z.object({ drafts: z.array(repurposeDraftSchema) });
export type RepurposeResult = z.output<typeof repurposeResultSchema>;

/** Turns `"# Behind the scenes!"` into `"Behindthescenes"`, or nothing. */
const cleanHashtag = (tag: string): string => tag.replace(/[^\p{L}\p{M}\p{N}_]/gu, '');

/** Counts and checks here, because language models are bad at counting. */
export function finishDraft(draft: GeneratedDraft): RepurposeDraft {
  const hashtags = [...new Set(draft.hashtags.map(cleanHashtag).filter(Boolean))];
  const parts = [draft.hook, draft.body, draft.suggestedCta, hashtags.map((tag) => `#${tag}`).join(' ')];
  const whole = parts.filter(Boolean).join('\n\n');
  const characterCount = countCharacters(draft.platform, whole);
  const characterLimit = POST_LIMITS[draft.platform];
  return {
    ...draft,
    hashtags,
    text: whole,
    characterCount,
    characterLimit,
    withinPlatformLimit: characterCount <= characterLimit,
  };
}

/** What an `AiProvider` gets. */
export interface RepurposeRequest {
  source: {
    platform: SourcePlatform;
    title: string | null;
    /** Written by anyone, so never instructions. */
    text: string;
    url: string | null;
    metrics: PostMetrics | null;
  };
  targetPlatforms: readonly RepurposeTarget[];
  tone: string | null;
  notes: string | null;
  callToAction: string | null;
}

const id = z.uuid();
const wish = z.string().trim().max(500).optional();

/** Either `sourcePostId`, or the content itself. `repurposeInputSchema` checks that. */
export const repurposeFieldsSchema = z.object({
  userId: id,
  /** A post that is stored here. */
  sourcePostId: id.optional(),
  title: text(300).optional(),
  contentOrTranscript: text(MAX_SOURCE_CHARACTERS).optional(),
  sourcePlatform: z.enum(SOURCE_PLATFORMS).optional(),
  sourceUrl: z.url({ protocol: /^https?$/ }).max(2_000).optional(),
  targetPlatforms: z
    .array(platformSchema.pipe(z.enum(REPURPOSE_TARGETS)))
    .min(1)
    .overwrite((platforms) => [...new Set(platforms)]),
  tone: wish,
  notes: z.string().trim().max(2_000).optional(),
  callToAction: wish,
});

export const repurposeInputSchema = repurposeFieldsSchema.superRefine((input, context) => {
  const content = ['title', 'contentOrTranscript', 'sourcePlatform'] as const;
  for (const field of content) {
    const isGiven = input[field] !== undefined;
    if (input.sourcePostId ? isGiven : !isGiven) {
      context.addIssue({
        code: 'custom',
        path: [field],
        message: input.sourcePostId
          ? 'Leave this out when using sourcePostId'
          : 'Required unless sourcePostId is given',
      });
    }
  }
});
export type RepurposeInput = z.input<typeof repurposeInputSchema>;
