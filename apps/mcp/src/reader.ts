import type { Services } from '@social-crm/api';
import type {
  AiBriefing,
  ContactDetail,
  CrmContact,
  FeedPost,
  ListContactsInput,
  ListFeedInput,
  ThreadComment,
} from '@social-crm/core';

/** The methods that only read. Everything else is out of reach here, by type. */
export interface ReadServices {
  accounts: Pick<Services['accounts'], 'listAccounts'>;
  feed: Pick<Services['feed'], 'listFeed'>;
  comments: Pick<Services['comments'], 'listComments' | 'listUnanswered'>;
  crm: Pick<Services['crm'], 'listContacts' | 'getContact'>;
  briefings: Pick<
    Services['briefings'],
    'getLatestBriefing' | 'listBriefings' | 'getPerformance'
  >;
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

const toBriefing = ({ userId: _userId, ...briefing }: AiBriefing) => briefing;

/** Reads through the services and shapes the answers for tools and resources alike. */
export function createReader(options: {
  services: ReadServices;
  userId: string;
  allowPrivateNotes: boolean;
}) {
  const { services, userId, allowPrivateNotes } = options;

  const toContact = ({ userId: _userId, notes, ...contact }: CrmContact) => ({
    ...contact,
    ...(allowPrivateNotes && { notes }),
  });
  const toContactDetail = ({ recentPosts, ...contact }: ContactDetail) => ({
    ...toContact(contact),
    recentPosts: recentPosts.map(toPost),
  });

  return {
    allowPrivateNotes,

    async feed(input: Omit<ListFeedInput, 'userId'>) {
      const { items, ...page } = await services.feed.listFeed({ ...input, userId });
      return { items: items.map(toPost), ...page };
    },

    /** The newest posts that need a reply, each with the comments that are waiting. */
    async unanswered(limit: number) {
      const { items, needsReplyCount } = await services.feed.listFeed({
        userId,
        needsReply: true,
        limit,
      });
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
      });
      return { items: items.map(toContact), ...page };
    },

    async contact(contactId: string) {
      return { contact: toContactDetail(await services.crm.getContact({ userId, contactId })) };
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
        services.feed.listFeed({ userId, feedSourceTypes: ['owned'], limit: RECENT_POSTS }),
      ]);
      return {
        platforms: platforms.map(({ ref: _ref, ...platform }) => platform),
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
        items: accounts.map(({ id, platform, handle, displayName, status, lastSync }) => ({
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
