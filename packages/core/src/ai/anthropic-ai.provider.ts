import { z } from 'zod';
import {
  HttpNetworkError,
  type HttpClient,
  type HttpResponse,
} from '../adapters/http-client.js';
import { describeUpstream } from '../adapters/live-shared.js';
import { PIPELINE_STAGE_LABELS, PIPELINE_TRACK_LABELS } from '../pipeline.js';
import type { ContactSummary } from '../types.js';
import {
  briefingContentSchema,
  type BriefingContent,
  type BriefingContext,
} from './briefing.js';
import {
  AiProviderError,
  toOutputSchema,
  UNTRUSTED_DATA_RULE,
  wrapUntrusted,
  type AiProvider,
} from './provider.js';
import {
  generatedDraftSchema,
  POST_LIMITS,
  type GeneratedDraft,
  type RepurposeRequest,
} from './repurpose.js';

const URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';

const messageSchema = z.object({
  stop_reason: z.string().nullable(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
const errorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    details: z.object({ error_code: z.string().nullish() }).nullish(),
  }),
});

const draftsSchema = z.object({ drafts: z.array(generatedDraftSchema).min(1).max(8) });

const BRIEFING_PROMPT = `You write a short daily briefing for a social media creator about their own accounts and contacts. You get a snapshot of their data as JSON.

${UNTRUSTED_DATA_RULE}

What to write:
- summary: 2 to 4 sentences on what matters most today. If there are no accounts, or nothing is waiting, say so kindly and suggest the next step.
- priorityActions: up to 5 unanswered comments worth answering first, using refs from unanswered.comments. Prefer questions, business requests and known contacts. In the detail, say why, and suggest an angle for the reply.
- relationshipNudges: up to 5 people, using refs from followUps.due, stalled and outOfTouch. Due follow-ups come first.
- performanceHighlights: at most one for each platform, using refs from performance. Newer posts have had less time to collect engagement, so do not overstate a drop.

Rules:
- Use only facts from the data. Never invent people, numbers, quotes or refs. Leave a list empty if there is nothing for it.
- Every item needs the ref of what it is about, copied exactly. Use each ref once.
- Titles have at most 8 words, details at most 2 sentences. Plain text without markdown, and no refs in the text.`;

const REPURPOSE_PROMPT = `You turn a creator's existing content into draft posts for other platforms. The creator edits and posts them by hand.

${UNTRUSTED_DATA_RULE}
The creator's own wishes are in <request> tags, outside the untrusted data. Follow them as far as they concern the drafts.

For each platform in targetPlatforms, write one draft in that platform's style:
- x: one sharp idea, 0 to 2 hashtags.
- threads: conversational, 0 to 1 hashtags.
- instagram: a caption with a strong first line, 3 to 5 hashtags.
- facebook: a short story that invites comments, 0 to 2 hashtags.

Rules:
- hook, body, suggestedCta and the hashtags are published together as one post, so do not repeat yourself. Together they must stay under characterLimits, with some room to spare.
- Say only what the content supports. Write in its language, in the creator's voice.
- suggestedCta is one short call to action, or an empty string. Link only to source.url, if there is one.
- hashtags are single words without #. Plain text without markdown.`;

/** Without ids, which the model has no use for. */
const describeContact = (contact: ContactSummary) => ({
  name: contact.displayName,
  tags: contact.tags,
  pipeline:
    contact.pipelineTrack && contact.pipelineStage
      ? `${PIPELINE_TRACK_LABELS[contact.pipelineTrack]}: ${PIPELINE_STAGE_LABELS[contact.pipelineStage]}`
      : null,
});

/**
 * How many accounts there are and when they were synced stays out, or the text would repeat it.
 * Agents may get to see that text without being allowed to know (`reader.ts` in `apps/mcp`).
 */
const describeContext = ({ accountCount, lastSyncedAt: _at, ...context }: BriefingContext) => ({
  ...context,
  hasAccounts: accountCount > 0,
  unanswered: {
    ...context.unanswered,
    comments: context.unanswered.comments.map(({ postId: _postId, contact, ...comment }) => ({
      ...comment,
      contact: contact && describeContact(contact),
    })),
  },
  followUps: {
    ...context.followUps,
    due: context.followUps.due.map(({ contact, ...item }) => ({
      ...item,
      contact: describeContact(contact),
    })),
  },
  stalled: context.stalled.map(({ contact, ...item }) => ({
    ...item,
    contact: describeContact(contact),
  })),
  outOfTouch: context.outOfTouch.map(({ contact, ...item }) => ({
    ...item,
    contact: describeContact(contact),
  })),
  performance: context.performance.map(({ topPost, ...item }) => {
    const { postId: _postId, externalUrl: _externalUrl, ...post } = topPost;
    return { ...item, topPost: post };
  }),
});

function toProviderError({ status, header, body }: HttpResponse): AiProviderError {
  const { message, details } = errorSchema.safeParse(body).data?.error ?? {};
  if (status === 401) {
    return new AiProviderError(
      'AI_AUTH_FAILED',
      'Anthropic did not accept the API key. Check ANTHROPIC_API_KEY.',
    );
  }
  if (status === 402 || details?.error_code === 'enforced_spend_limit_reached') {
    return new AiProviderError(
      'AI_SPEND_LIMIT',
      'Your Anthropic credits ran out, or a spending limit was reached. Check billing in the Claude Console.',
    );
  }
  if (status === 429) {
    // An empty header would count as 0.
    const seconds = Number(header('retry-after')?.trim());
    return new AiProviderError(
      'AI_RATE_LIMITED',
      'Anthropic is limiting requests. Try again in a few minutes.',
      { retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : null },
    );
  }
  if (status >= 500) {
    return new AiProviderError(
      'AI_UNAVAILABLE',
      `Anthropic is not available right now (${status}). Try again in a few minutes.`,
    );
  }
  return new AiProviderError(
    'AI_REQUEST_REFUSED',
    `Anthropic refused the request (${status}): ${describeUpstream(message)}`,
  );
}

function assertFinished(stopReason: string | null): void {
  if (stopReason === 'max_tokens') {
    throw new AiProviderError(
      'AI_BAD_RESPONSE',
      'The answer was cut off at the length limit. Raise ANTHROPIC_MAX_TOKENS.',
    );
  }
  if (stopReason === 'refusal') {
    throw new AiProviderError('AI_BAD_RESPONSE', 'Claude declined to write about this content.');
  }
}

export interface AnthropicAiProviderOptions {
  /** Needs a timeout of a minute or more: writing takes a while. */
  http: HttpClient;
  apiKey: string;
  /** Has to support `output_config.effort`. */
  model: string;
  /** For each answer. Models that always think need room for that as well. */
  maxTokens: number;
}

/**
 * Uses the Anthropic Messages API with structured outputs. Never retries by itself,
 * because each attempt can cost money.
 */
export class AnthropicAiProvider implements AiProvider {
  readonly name = 'anthropic';
  readonly model: string;
  readonly #options: AnthropicAiProviderOptions;

  constructor(options: AnthropicAiProviderOptions) {
    this.model = options.model;
    this.#options = options;
  }

  generateBriefing(context: BriefingContext): Promise<BriefingContent> {
    return this.#ask(
      BRIEFING_PROMPT,
      `${wrapUntrusted(describeContext(context))}\n\nWrite the briefing.`,
      briefingContentSchema,
    );
  }

  async generateRepurposeDrafts(request: RepurposeRequest): Promise<GeneratedDraft[]> {
    const { source, targetPlatforms, ...wishes } = request;
    const characterLimits = Object.fromEntries(
      targetPlatforms.map((platform) => [platform, POST_LIMITS[platform]]),
    );
    const { drafts } = await this.#ask(
      REPURPOSE_PROMPT,
      [
        wrapUntrusted({ source }),
        `<request>\n${JSON.stringify({ targetPlatforms, characterLimits, ...wishes }).replaceAll('<', '\\u003c')}\n</request>`,
        'Write the drafts.',
      ].join('\n\n'),
      draftsSchema,
    );
    return targetPlatforms.map((platform) => {
      const draft = drafts.find((candidate) => candidate.platform === platform);
      if (!draft) {
        throw new AiProviderError('AI_BAD_RESPONSE', `Claude left out the draft for ${platform}. Try again.`);
      }
      return draft;
    });
  }

  async #ask<Schema extends z.ZodType>(
    system: string,
    content: string,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    const { http, apiKey, model, maxTokens } = this.#options;
    let response: HttpResponse;
    try {
      response = await http({
        method: 'POST',
        url: URL,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': API_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content }],
          output_config: {
            // Short texts need little thinking, which costs time, money and room for the answer.
            effort: 'low',
            format: { type: 'json_schema', schema: toOutputSchema(schema) },
          },
        }),
      });
    } catch (error) {
      if (!(error instanceof HttpNetworkError)) throw error;
      throw new AiProviderError(
        'AI_UNAVAILABLE',
        "Anthropic didn't answer in time. Try again in a few minutes.",
        { cause: error },
      );
    }
    if (response.status !== 200) throw toProviderError(response);

    const message = messageSchema.safeParse(response.body).data;
    assertFinished(message?.stop_reason ?? null);
    const text = message?.content.findLast((block) => block.type === 'text')?.text;
    let answer: unknown;
    try {
      answer = JSON.parse(text ?? '');
    } catch {
      answer = null;
    }
    const parsed = schema.safeParse(answer);
    // The Zod error is not attached: it can quote the answer.
    if (!parsed.success) {
      throw new AiProviderError('AI_BAD_RESPONSE', "Claude's answer wasn't in the expected form. Try again.");
    }
    return parsed.data;
  }
}
