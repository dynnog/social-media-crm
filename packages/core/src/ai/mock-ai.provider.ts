import { PIPELINE_STAGE_LABELS, PIPELINE_TRACK_LABELS } from '../pipeline.js';
import { PLATFORM_LABELS } from '../types.js';
import type { BriefingContent, BriefingContext, BriefingNote } from './briefing.js';
import type { AiProvider } from './provider.js';
import {
  finishDraft,
  type GeneratedDraft,
  type RepurposeRequest,
  type RepurposeTarget,
} from './repurpose.js';

const MAX_NOTES = 5;

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

function describePerformance(item: BriefingContext['performance'][number]): BriefingNote {
  const platform = PLATFORM_LABELS[item.platform];
  const { changePercent: change, recent, baseline, topPost } = item;
  const title =
    change === null
      ? `${platform}: nothing to compare with yet`
      : change === 0
        ? `${platform} is steady`
        : `${platform} is ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}%`;
  const latest =
    recent.posts === 1
      ? `Your latest post got ${recent.average} engagements`
      : `Your latest ${recent.posts} posts averaged ${recent.average} engagements`;
  const comparison = baseline ? `${latest}, against ${baseline.average} before.` : `${latest}.`;
  return {
    ref: item.ref,
    title,
    detail: `${comparison} Your best was "${topPost.excerpt || 'a post without text'}" with ${topPost.engagement}.`,
  };
}

function summarize(context: BriefingContext): string {
  const { unanswered, followUps, stalled, outOfTouch, performance } = context;
  if (context.accountCount === 0) {
    return 'All clear. Connect an account and sync it to get your first real briefing.';
  }
  const parts = [
    unanswered.commentCount > 0 &&
      `${plural(unanswered.commentCount, 'comment')} on ${plural(unanswered.postCount, 'post')} ${unanswered.commentCount === 1 ? 'is' : 'are'} waiting for a reply.`,
    followUps.dueCount > 0 && `${plural(followUps.dueCount, 'follow-up')} due.`,
    stalled.length > 0 && `${plural(stalled.length, 'pipeline contact')} gone quiet.`,
    outOfTouch.length > 0 && `${plural(outOfTouch.length, 'VIP or watchlist contact')} out of touch.`,
  ].filter(Boolean);
  const best = performance
    .filter((item) => (item.changePercent ?? 0) > 0)
    .sort((a, b) => (b.changePercent ?? 0) - (a.changePercent ?? 0))[0];
  if (best) parts.push(`${PLATFORM_LABELS[best.platform]} has the most momentum, up ${best.changePercent}%.`);
  return parts.length > 0 ? parts.join(' ') : 'All clear. Nothing is waiting for you right now.';
}

function brief(context: BriefingContext): BriefingContent {
  const stageOf = ({ pipelineTrack, pipelineStage }: (typeof context.stalled)[number]['contact']) =>
    pipelineTrack && pipelineStage
      ? `${PIPELINE_TRACK_LABELS[pipelineTrack]}, ${PIPELINE_STAGE_LABELS[pipelineStage]}`
      : null;
  // Contacts and questions first. The sort is stable, so otherwise the newest stay first.
  const urgency = (comment: BriefingContext['unanswered']['comments'][number]) =>
    (comment.contact ? 2 : 0) + (comment.excerpt.includes('?') ? 1 : 0);
  return {
    summary: summarize(context),
    priorityActions: [...context.unanswered.comments]
      .sort((a, b) => urgency(b) - urgency(a))
      .slice(0, MAX_NOTES)
      .map((comment) => {
        const stage = comment.contact && stageOf(comment.contact);
        const reason = comment.contact
          ? `They are in your contacts${stage ? ` (${stage})` : ''}.`
          : comment.excerpt.includes('?')
            ? 'They asked a question.'
            : 'A short thank-you keeps the conversation going.';
        return {
          ref: comment.ref,
          title: `Reply to ${comment.authorDisplayName} on ${PLATFORM_LABELS[comment.platform]}`,
          detail: reason,
        };
      }),
    relationshipNudges: [
      ...context.followUps.due.map(({ ref, contact, nextFollowUpNote }) => ({
        ref,
        title: `Follow up with ${contact.displayName}`,
        detail: nextFollowUpNote ?? 'The follow-up you planned is due.',
      })),
      ...context.stalled.map(({ ref, contact, quietDays }) => ({
        ref,
        title: `Move ${contact.displayName} forward`,
        detail: `Quiet for ${plural(quietDays, 'day')} at ${stageOf(contact) ?? 'their stage'}.`,
      })),
      ...context.outOfTouch.map(({ ref, contact, quietDays }) => ({
        ref,
        title: `Check in with ${contact.displayName}`,
        detail: `No interaction for ${plural(quietDays, 'day')}.`,
      })),
    ].slice(0, MAX_NOTES),
    performanceHighlights: context.performance.map(describePerformance),
  };
}

const HASHTAG_COUNT: Record<RepurposeTarget, number> = { x: 1, threads: 1, instagram: 5, facebook: 2 };
const STOP_WORDS = new Set(['about', 'after', 'their', 'there', 'these', 'this', 'that', 'what', 'when', 'with', 'your', 'from', 'have', 'every']);

function firstSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > max / 3 ? cut.slice(0, end + 1) : `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))}…`;
}

function draft(platform: RepurposeTarget, request: RepurposeRequest): GeneratedDraft {
  const { source, callToAction } = request;
  const content = source.text.replace(/\s+/g, ' ').trim();
  const topic = source.title ?? firstSentences(content, 80);
  const words = topic.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  const hashtags = [...new Set(words)]
    .filter((word) => !STOP_WORDS.has(word))
    .slice(0, HASHTAG_COUNT[platform]);
  const verb = source.platform === 'youtube' ? 'Watch' : 'See';
  const link = source.url ? `${verb} it here: ${source.url}` : '';
  const suggestedCta = [callToAction, link].filter(Boolean).join(' ') || 'What would you add?';
  const make = (hook: string, room: number): GeneratedDraft => ({
    platform,
    hook,
    body: firstSentences(content, room),
    hashtags,
    suggestedCta,
  });

  const hooks: Record<RepurposeTarget, string> = {
    x: topic,
    threads: `${topic}. Here is the short version:`,
    instagram: `${topic} ✨`,
    facebook: `New: ${topic}`,
  };
  const sizes = { x: [150, 90, 50, 25], threads: [260, 160, 80, 40], instagram: [900], facebook: [900] };
  const attempts = sizes[platform].map((room) => make(hooks[platform], room));
  const fits = (attempt: GeneratedDraft) => finishDraft(attempt).withinPlatformLimit;
  return attempts.find(fits) ?? make(firstSentences(topic, 60), 25);
}

/** Deterministic, free and offline. Writes about the real data it is given. */
export class MockAiProvider implements AiProvider {
  readonly name = 'mock';
  readonly model = 'mock';

  async generateBriefing(context: BriefingContext): Promise<BriefingContent> {
    return brief(context);
  }

  async generateRepurposeDrafts(request: RepurposeRequest): Promise<GeneratedDraft[]> {
    return request.targetPlatforms.map((platform) => draft(platform, request));
  }
}
