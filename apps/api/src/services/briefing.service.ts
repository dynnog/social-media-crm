import {
  ConflictError,
  decodeCursor,
  finishDraft,
  generateBriefingInputSchema,
  getPerformanceInputSchema,
  groundBriefing,
  listBriefingsInputSchema,
  NotFoundError,
  PlanLimitError,
  QuotaExceededError,
  repurposeInputSchema,
  tiersWith,
  toPage,
  ValidationError,
  type AccountRepository,
  type AiBriefing,
  type AiProvider,
  type BriefingKind,
  type BriefingRepository,
  type ContactRepository,
  type GenerateBriefingInput,
  type GetPerformanceInput,
  type ListBriefingsInput,
  type Page,
  type PlatformPerformance,
  type PostRepository,
  type RepurposeInput,
  type RepurposeRequest,
  type RepurposeResult,
  type SourcePlatform,
  type UsagePeriod,
  type UsageRepository,
} from '@social-crm/core';
import { assembleContext, assemblePerformance } from './briefing-context.js';
import { parseInput } from './parse-input.js';
import { localClock, monthOf, nextMonthDate } from './periods.js';
import { planOrThrow, TIER_NAMES, type PlanService, type UserLimits } from './plan.service.js';

export interface BriefingSchedule {
  enabled: boolean;
  /** From this hour of the day on, 0 to 23. */
  hour: number;
  /** An IANA name. `undefined` is the time zone of this machine. */
  timeZone: string | undefined;
}

/**
 * Writes text for the user to read, from data that is already stored. It has no access to
 * the platforms, so nothing here can publish anything.
 *
 * Methods that generate reject with `AiProviderError` if the provider fails, saving nothing,
 * and with `QuotaExceededError` before asking it if the user has reached a limit, or with
 * `PlanLimitError` if their plan does not include it. An attempt that fails does not count.
 */
export interface BriefingService {
  /**
   * Writes and stores a briefing about right now, up to `manualBriefingsPerDay`. Rejects
   * with `ConflictError` while another one is being written, because each can cost money.
   */
  generateBriefing(input: GenerateBriefingInput): Promise<AiBriefing>;
  /**
   * Writes today's morning briefing, unless it is too early, already there or not in the plan. Safe to call
   * at any time and as often as you like. Returns the briefing if it wrote one.
   */
  generateScheduledBriefing(input: GenerateBriefingInput): Promise<AiBriefing | null>;
  /** Newest first. */
  listBriefings(input: ListBriefingsInput): Promise<Page<AiBriefing>>;
  getLatestBriefing(input: GenerateBriefingInput): Promise<AiBriefing | null>;
  /** The same comparison as in a briefing, about right now and without any AI. */
  getPerformance(input: GetPerformanceInput): Promise<PlatformPerformance[]>;
  /**
   * Suggests posts for other platforms, based on a stored post or on pasted content. They
   * are returned and not stored. Each draft counts towards `aiDraftsPerMonth`.
   */
  repurposeContent(input: RepurposeInput): Promise<RepurposeResult>;
}

export function createBriefingService(deps: {
  accounts: AccountRepository;
  posts: PostRepository;
  contacts: ContactRepository;
  briefings: BriefingRepository;
  ai: AiProvider;
  usage: UsageRepository;
  plans: PlanService;
  schedule: BriefingSchedule;
  now: () => Date;
}): BriefingService {
  const { accounts, posts, briefings, ai, usage, plans, schedule, now } = deps;
  const generating = new Set<string>();

  /** For what a plan does not have at all, where waiting for tomorrow would not help. */
  function notInPlan(limits: UserLimits, feature: 'briefings' | 'ai_drafts'): PlanLimitError {
    const { tier } = planOrThrow(limits);
    const name = feature === 'briefings' ? 'new AI briefings' : 'AI drafts';
    return new PlanLimitError(
      `The ${TIER_NAMES[tier]} plan does not include ${name}. Those you have stay here.`,
      feature,
      tier,
      tiersWith(tier, (plan) =>
        feature === 'briefings' ? plan.manualBriefingsPerDay > 0 : plan.aiDraftsPerMonth > 0,
      ),
    );
  }

  /** Counts `amount` before `work` starts, all or nothing, and takes it back if that fails. */
  async function countedAs<T>(
    period: UsagePeriod,
    amount: number,
    cap: number,
    explain: (left: number) => string,
    work: () => Promise<T>,
  ): Promise<T> {
    if ((await usage.reserve(period, { wanted: amount, minimum: amount, cap })) === null) {
      throw new QuotaExceededError(explain(Math.max(cap - (await usage.get(period)), 0)));
    }
    try {
      return await work();
    } catch (error) {
      await usage.release(period, amount);
      throw error;
    }
  }

  async function generate(userId: string, kind: BriefingKind, at: Date): Promise<AiBriefing | null> {
    if (generating.has(userId)) throw new ConflictError('A briefing is already being written');
    generating.add(userId);
    try {
      if (kind === 'scheduled_morning') return await write(userId, kind, at);
      const limits = await plans.limitsOf(userId);
      const cap = limits.manualBriefingsPerDay;
      if (cap === 0 && limits.plan) throw notInPlan(limits, 'briefings');
      return await countedAs(
        { userId, meter: 'manual_briefing', period: localClock(at, schedule.timeZone).date },
        1,
        cap,
        () =>
          `You can write ${cap === 1 ? 'one new briefing' : `${cap} new briefings`} a day, besides the morning briefing. Try again tomorrow.`,
        () => write(userId, kind, at),
      );
    } finally {
      generating.delete(userId);
    }
  }

  async function write(userId: string, kind: BriefingKind, at: Date): Promise<AiBriefing | null> {
    const context = await assembleContext(deps, userId, at);
    const content = groundBriefing(context, await ai.generateBriefing(context));
    return briefings.save({
      id: crypto.randomUUID(),
      userId,
      kind,
      briefingDate: localClock(at, schedule.timeZone).date,
      provider: ai.name,
      model: ai.model,
      content,
      context,
      createdAt: at.toISOString(),
    });
  }

  async function readSource(
    userId: string,
    input: { sourcePostId?: string | undefined } & Partial<
      Record<'title' | 'contentOrTranscript' | 'sourceUrl', string | undefined>
    > & { sourcePlatform?: SourcePlatform | undefined },
  ): Promise<RepurposeRequest['source']> {
    if (!input.sourcePostId) {
      return {
        platform: input.sourcePlatform ?? 'other',
        title: input.title ?? null,
        text: input.contentOrTranscript ?? '',
        url: input.sourceUrl ?? null,
        metrics: null,
      };
    }
    const post = await posts.findFeedPost(userId, input.sourcePostId);
    if (!post) throw new NotFoundError('post', input.sourcePostId);
    const { platform, title, metrics } = post;
    const text = post.body.trim() || (title ?? '');
    if (!text) throw new ValidationError('This post has no text to work with');
    return {
      platform: platform === 'twitch' || platform === 'linkedin' ? 'other' : platform,
      title,
      text,
      url: input.sourceUrl ?? post.externalUrl,
      metrics,
    };
  }

  return {
    async generateBriefing(input) {
      const { userId } = parseInput(generateBriefingInputSchema, input);
      const briefing = await generate(userId, 'on_demand', now());
      if (!briefing) throw new Error('The briefing was not saved');
      return briefing;
    },

    async generateScheduledBriefing(input) {
      const { userId } = parseInput(generateBriefingInputSchema, input);
      // Read once, so that a briefing started just before midnight does not take the next day's place.
      const at = now();
      const { date, hour } = localClock(at, schedule.timeZone);
      // Checked before writing, so that a restart does not pay for a briefing it cannot save.
      if (hour < schedule.hour || (await briefings.hasScheduled(userId, date))) return null;
      if (!(await plans.limitsOf(userId)).morningBriefing) return null;
      return generate(userId, 'scheduled_morning', at);
    },

    async listBriefings(input) {
      const { userId, limit, cursor } = parseInput(listBriefingsInputSchema, input);
      const rows = await briefings.list({ userId, after: decodeCursor(cursor), limit: limit + 1 });
      return toPage(rows, limit, (row) => ({ timestamp: row.createdAt, id: row.id }));
    },

    async getLatestBriefing(input) {
      const { userId } = parseInput(generateBriefingInputSchema, input);
      const [latest] = await briefings.list({ userId, after: null, limit: 1 });
      return latest ?? null;
    },

    async getPerformance(input) {
      const { userId } = parseInput(getPerformanceInputSchema, input);
      return assemblePerformance(posts, userId, await accounts.list(userId));
    },

    async repurposeContent(input) {
      const { userId, targetPlatforms, tone, notes, callToAction, ...source } = parseInput(
        repurposeInputSchema,
        input,
      );
      const request: RepurposeRequest = {
        source: await readSource(userId, source),
        targetPlatforms,
        tone: tone || null,
        notes: notes || null,
        callToAction: callToAction || null,
      };
      const at = now();
      const limits = await plans.limitsOf(userId);
      const cap = limits.aiDraftsPerMonth;
      if (cap === 0 && limits.plan) throw notInPlan(limits, 'ai_drafts');
      const drafts = await countedAs(
        { userId, meter: 'ai_draft', period: monthOf(at) },
        targetPlatforms.length,
        cap,
        (left) =>
          `${left === 0 ? 'None' : `Only ${left}`} of your ${cap} AI drafts for this month ${left === 1 ? 'is' : 'are'} left. You get new ones on ${nextMonthDate(at)}.`,
        () => ai.generateRepurposeDrafts(request),
      );
      return { drafts: drafts.map(finishDraft) };
    },
  };
}
