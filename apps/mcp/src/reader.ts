import type { Services } from '@social-crm/api';
import {
  isMetaPlatform,
  NotFoundError,
  PLATFORMS,
  type AiBriefing,
  type ContactDetail,
  type CrmContact,
  type FeedPost,
  type ListContactsInput,
  type ListFeedInput,
  type Platform,
  type ThreadComment,
} from '@social-crm/core';

/** The methods that only read. Everything else is out of reach here, by type. */
export interface ReadServices {
  accounts: Pick<Services['accounts'], 'listAccounts'>;
  feed: Pick<Services['feed'], 'listFeed' | 'getPost'>;
  comments: Pick<Services['comments'], 'listComments' | 'listUnanswered'>;
  crm: Pick<Services['crm'], 'listContacts' | 'getContact'>;
  briefings: Pick<
    Services['briefings'],
    'getLatestBriefing' | 'listBriefings' | 'getPerformance'
  >;
  mcpAccess: Pick<Services['mcpAccess'], 'getAccess'>;
}

/** The newest ones. `unansweredCount` of the post tells whether there are more. */
const UNANSWERED_PER_POST = 20;
const FOLLOW_UPS = 50;
const RECENT_POSTS = 10;

// What agents get to see. Each leaves out what is private, internal or of no use to them.

const toPost = ({ platformPostId: _platformId, mediaUrls: _urls, ...post }: FeedPost) => post;

const toComment = ({
  platformCommentId: _platformId,
  postId: _postId,
  platform: _platform,
  ...comment
}: ThreadComment) => comment;

const NOT_META = PLATFORMS.filter((platform) => !isMetaPlatform(platform));
const isNotMeta = ({ platform }: { platform: Platform }): boolean => !isMetaPlatform(platform);

/** Whether a briefing may say anything about Meta. If that cannot be told, it may. */
const mentionsMeta = ({ context: { unanswered, performance } }: AiBriefing): boolean =>
  unanswered.commentCount > unanswered.comments.length ||
  !unanswered.comments.every(isNotMeta) ||
  !performance.every(isNotMeta);

/**
 * Reads through the services and shapes the answers for tools and resources alike.
 *
 * Without `sharesMetaData`, nothing here returns anything from Instagram, Facebook or Threads,
 * nor lets an agent find out about it by filtering or searching. Whatever is added here has to
 * keep to that.
 */
export function createReader(options: {
  services: ReadServices;
  userId: string;
  allowPrivateNotes: boolean;
  sharesMetaData: boolean;
}) {
  const { services, userId, allowPrivateNotes, sharesMetaData } = options;
  /** `undefined` for all of them. */
  const visible = sharesMetaData ? undefined : NOT_META;

  const listFeed = async ({ platforms, ...input }: Omit<ListFeedInput, 'userId'>) => {
    const allowed = visible && platforms ? platforms.filter((name) => visible.includes(name)) : visible;
    // An empty filter would not mean "none" to the service.
    if (allowed?.length === 0) return { items: [], nextCursor: null, needsReplyCount: 0 };
    return services.feed.listFeed({ ...input, userId, platforms: allowed ?? platforms });
  };

  const toBriefing = ({ userId: _userId, content, context, ...briefing }: AiBriefing) => {
    if (sharesMetaData) return { ...briefing, content, context };
    // These count accounts of Meta too, also those that nothing else in the briefing is about.
    const { accountCount: _count, lastSyncedAt: _at, ...facts } = context;
    if (!mentionsMeta({ userId: _userId, content, context, ...briefing })) {
      return { ...briefing, content, context: facts };
    }
    // The AI wrote one text about everything, so none of it can be told apart. The same goes
    // for the totals. What is left are facts about contacts and about other platforms.
    const { unanswered, performance, ...others } = facts;
    return {
      ...briefing,
      content: null,
      context: {
        ...others,
        unanswered: { comments: unanswered.comments.filter(isNotMeta) },
        performance: performance.filter(isNotMeta),
      },
    };
  };

  const toContact = ({ userId: _userId, notes, handles, ...contact }: CrmContact) => ({
    ...contact,
    handles: sharesMetaData ? handles : handles.filter(isNotMeta),
    ...(allowPrivateNotes && { notes }),
  });
  const toContactDetail = ({ recentPosts, ...contact }: ContactDetail) => ({
    ...toContact(contact),
    recentPosts: recentPosts.map(toPost),
  });

  return {
    async feed(input: Omit<ListFeedInput, 'userId'>) {
      const { items, ...page } = await listFeed(input);
      return { items: items.map(toPost), ...page };
    },

    /** The newest posts that need a reply, each with the comments that are waiting. */
    async unanswered(limit: number) {
      const { items, needsReplyCount } = await listFeed({ needsReply: true, limit });
      const posts = await Promise.all(
        items.map(async (post) => {
          const comments = await services.comments.listUnanswered({
            userId,
            postId: post.id,
            limit: UNANSWERED_PER_POST,
          });
          return { ...toPost(post), unansweredComments: comments.map(toComment) };
        }),
      );
      return { needsReplyCount, items: posts };
    },

    async comments(input: { postId: string; limit?: number; cursor?: string | undefined }) {
      if (!sharesMetaData && !isNotMeta(await services.feed.getPost({ userId, postId: input.postId }))) {
        // Exactly what they get for a post that does not exist, so that they cannot tell it does.
        throw new NotFoundError('post', input.postId);
      }
      const { items, reply, ...thread } = await services.comments.listComments({
        ...input,
        userId,
      });
      return { postId: input.postId, items: items.map(toComment), ...thread, reply };
    },

    async contacts(input: Omit<ListContactsInput, 'userId' | 'searchNotes'>) {
      const { items, ...page } = await services.crm.listContacts({
        ...input,
        userId,
        // Otherwise an agent could find out what the notes say by searching for it.
        searchNotes: allowPrivateNotes,
        // The same goes for handles that it would not get to see.
        searchHandlesOn: visible,
      });
      return { items: items.map(toContact), ...page };
    },

    async contact(contactId: string) {
      const contact = await services.crm.getContact({ userId, contactId, postPlatforms: visible });
      return { contact: toContactDetail(contact) };
    },

    async followUpsDue() {
      const { items, nextCursor } = await services.crm.listContacts({
        userId,
        followUpDue: true,
        limit: FOLLOW_UPS,
      });
      return { items: items.map(toContact), hasMore: nextCursor !== null };
    },

    async performance() {
      const [platforms, { items }] = await Promise.all([
        services.briefings.getPerformance({ userId }),
        listFeed({ feedSourceTypes: ['owned'], limit: RECENT_POSTS }),
      ]);
      return {
        platforms: platforms
          .filter((platform) => sharesMetaData || isNotMeta(platform))
          .map(({ ref: _ref, ...platform }) => platform),
        recentPosts: items.map(toPost),
      };
    },

    async latestBriefing() {
      const briefing = await services.briefings.getLatestBriefing({ userId });
      return { briefing: briefing && toBriefing(briefing) };
    },

    /** Earlier ones come without the facts behind them, which would fill pages. */
    async briefingWithHistory(historyLimit: number) {
      const { items } = await services.briefings.listBriefings({ userId, limit: historyLimit + 1 });
      const [latest, ...earlier] = items.map(toBriefing);
      return {
        briefing: latest ?? null,
        history: earlier.map(({ context: _context, ...briefing }) => briefing),
      };
    },

    /** Picks fields instead of leaving some out, so that nothing about logins can slip in. */
    async accounts() {
      const accounts = await services.accounts.listAccounts({ userId });
      return {
        items: accounts
          .filter((account) => sharesMetaData || isNotMeta(account))
          .map(({ id, platform, handle, displayName, status, lastSync }) => ({
          id,
          platform,
          handle,
          displayName,
          status,
          lastSyncedAt: lastSync?.at ?? null,
        })),
      };
    },
  };
}

export type CrmReader = ReturnType<typeof createReader>;
