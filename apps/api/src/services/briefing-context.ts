import {
  stagesOf,
  VIP_TAG,
  WATCHLIST_TAG,
  type AccountRepository,
  type BriefingContext,
  type ContactRepository,
  type ContactSummary,
  type CrmContact,
  type FeedPost,
  type Platform,
  type PlatformPerformance,
  type PostRepository,
} from '@social-crm/core';

const DAY_MS = 86_400_000;
/** The same as the "Out of touch" filter in the web app. */
const QUIET_DAYS = 14;
const MAX_COMMENTS = 10;
const MAX_CONTACTS = 5;
/** Enough to find the few that are shown, after leaving some out. */
const CONTACTS_TO_CHECK = 100;
const MAX_RECENT_POSTS = 3;
const MAX_BASELINE_POSTS = 20;

/** On one line, and short enough that a long text does not crowd out the others. */
function excerpt(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max).toWellFormed()}…`;
}

const toSummary = (contact: CrmContact): ContactSummary => ({
  id: contact.id,
  displayName: contact.displayName,
  tags: contact.tags,
  pipelineTrack: contact.pipelineTrack,
  pipelineStage: contact.pipelineStage,
});

const engagementOf = ({ metrics, commentCount }: FeedPost): number =>
  (metrics?.likes ?? 0) + (metrics?.shares ?? 0) + commentCount;

function averageOf(posts: readonly FeedPost[]): number {
  return posts.reduce((sum, post) => sum + engagementOf(post), 0) / posts.length;
}

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;

/**
 * Compares the latest posts, at most three, with up to twenty before them. With few
 * posts, the older half is the baseline. `null` if there is nothing to measure.
 */
export function comparePerformance(
  platform: Platform,
  newestFirst: readonly FeedPost[],
): PlatformPerformance | null {
  const measured = newestFirst.filter(
    ({ metrics }) => metrics && Object.values(metrics).some((value) => value !== null),
  );
  const recentCount = Math.min(MAX_RECENT_POSTS, Math.max(1, Math.floor(measured.length / 2)));
  const recent = measured.slice(0, recentCount);
  const baseline = measured.slice(recentCount, recentCount + MAX_BASELINE_POSTS);
  const [first, ...others] = [...recent, ...baseline];
  if (!first) return null;
  const top = others.reduce((best, post) => (engagementOf(post) > engagementOf(best) ? post : best), first);
  const recentAverage = averageOf(recent);
  const baselineAverage = baseline.length > 0 ? averageOf(baseline) : null;
  return {
    ref: platform,
    platform,
    recent: { posts: recent.length, average: oneDecimal(recentAverage) },
    baseline:
      baselineAverage === null
        ? null
        : { posts: baseline.length, average: oneDecimal(baselineAverage) },
    // Nothing can be a percentage of zero.
    changePercent: baselineAverage
      ? Math.round(((recentAverage - baselineAverage) / baselineAverage) * 100)
      : null,
    topPost: {
      postId: top.id,
      excerpt: excerpt(top.title ?? top.body, 140),
      engagement: engagementOf(top),
      views: top.metrics?.views ?? null,
      publishedAt: top.publishedAt,
      externalUrl: top.externalUrl,
    },
  };
}

/** For each platform with an account and something to measure. */
export async function assemblePerformance(
  posts: PostRepository,
  userId: string,
  accounts: readonly { platform: Platform }[],
): Promise<PlatformPerformance[]> {
  const platforms = [...new Set(accounts.map((account) => account.platform))];
  const performance = await Promise.all(
    platforms.map(async (platform) =>
      comparePerformance(
        platform,
        await posts.listFeed({
          userId,
          platforms: [platform],
          feedSourceTypes: ['owned'],
          after: null,
          limit: MAX_RECENT_POSTS + MAX_BASELINE_POSTS,
        }),
      ),
    ),
  );
  return performance.filter((item) => item !== null);
}

/** Gathers what a briefing is about from the database. Never contacts a platform. */
export async function assembleContext(
  { accounts, posts, contacts }: {
    accounts: AccountRepository;
    posts: PostRepository;
    contacts: ContactRepository;
  },
  userId: string,
  now: Date,
): Promise<BriefingContext> {
  const quietSince = new Date(now.getTime() - QUIET_DAYS * DAY_MS).toISOString();
  const page = { userId, after: null, limit: CONTACTS_TO_CHECK };
  const due = { userId, followUpBy: now.toISOString() };
  const [accountList, unanswered, postCount, dueContacts, dueCount, inPipeline, important, pipeline] =
    await Promise.all([
      accounts.list(userId),
      posts.listUnanswered(userId, MAX_COMMENTS),
      posts.countNeedingReply({ userId }),
      contacts.list({ ...due, after: null, limit: MAX_CONTACTS }),
      contacts.count(due),
      contacts.list({ ...page, inPipeline: true, staleSince: quietSince }),
      contacts.list({ ...page, anyTag: [VIP_TAG, WATCHLIST_TAG], staleSince: quietSince }),
      contacts.countByStage(userId),
    ]);

  const performance = await assemblePerformance(posts, userId, accountList);

  // Each contact is mentioned once, for the most pressing reason.
  const mentioned = new Set<string>();
  const mention = (contact: CrmContact) => {
    mentioned.add(contact.id);
    return { ref: `contact-${mentioned.size}`, contact: toSummary(contact) };
  };
  const quietDaysOf = ({ lastInteractionAt, createdAt }: CrmContact): number =>
    // Someone added yesterday has not been neglected, even without any interaction.
    Math.max(0, Math.floor((now.getTime() - Date.parse(lastInteractionAt ?? createdAt)) / DAY_MS));
  const mentionQuiet = (candidates: readonly CrmContact[]) =>
    candidates
      .filter((contact) => !mentioned.has(contact.id) && quietDaysOf(contact) >= QUIET_DAYS)
      .sort((a, b) => quietDaysOf(b) - quietDaysOf(a))
      .slice(0, MAX_CONTACTS)
      .map((contact) => ({ ...mention(contact), quietDays: quietDaysOf(contact) }));

  return {
    lastSyncedAt:
      accountList
        .flatMap(({ lastSync }) => (lastSync ? [lastSync.at] : []))
        .sort()
        .at(-1) ?? null,
    accountCount: accountList.length,
    unanswered: {
      commentCount: unanswered.total,
      postCount,
      comments: unanswered.newest.map(({ comment, post }, index) => ({
        ref: `comment-${index + 1}`,
        postId: post.id,
        platform: post.platform,
        postExcerpt: excerpt(post.title ?? post.body, 140),
        excerpt: excerpt(comment.body, 280),
        authorHandle: comment.authorHandle,
        authorDisplayName: comment.authorDisplayName,
        contact: comment.contact,
        publishedAt: comment.publishedAt,
      })),
    },
    followUps: {
      dueCount,
      due: dueContacts.flatMap((contact) =>
        contact.nextFollowUpAt
          ? [
              {
                ...mention(contact),
                nextFollowUpAt: contact.nextFollowUpAt,
                nextFollowUpNote: contact.nextFollowUpNote,
              },
            ]
          : [],
      ),
    },
    // At the last stage there is nothing left to move forward.
    stalled: mentionQuiet(
      inPipeline.filter(
        ({ pipelineTrack: track, pipelineStage }) =>
          track !== null && stagesOf(track).at(-1) !== pipelineStage,
      ),
    ),
    outOfTouch: mentionQuiet(important),
    pipeline,
    performance,
  };
}
