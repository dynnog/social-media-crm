import {
  decodeCursor,
  getPostInputSchema,
  listFeedInputSchema,
  NotFoundError,
  toPage,
  triagePostInputSchema,
  type FeedPage,
  type FeedPost,
  type GetPostInput,
  type ListFeedInput,
  type PostRepository,
  type TriagePostInput,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

const DAY_MS = 86_400_000;

export interface FeedService {
  /**
   * Posts from all of the user's accounts, newest first, optionally filtered.
   * Rejects with `InvalidCursorError` if the cursor did not come from this method.
   *
   * With `needsReply`, only posts with comments that are waiting for an answer. What
   * counts as one is described at `FeedPost.unansweredCount`.
   */
  listFeed(input: ListFeedInput): Promise<FeedPage>;

  /** Rejects with `NotFoundError` if the user has no such post. */
  getPost(input: GetPostInput): Promise<FeedPost>;

  /**
   * Marks the post's comments as handled without replying, so that it no longer needs a
   * reply until sync stores another comment. Repeating it is harmless.
   */
  triagePost(input: TriagePostInput): Promise<FeedPost>;
}

export function createFeedService(deps: {
  posts: PostRepository;
  now: () => Date;
}): FeedService {
  return {
    async listFeed(input) {
      const { limit, cursor, needsReply, sinceDays, ...rest } = parseInput(
        listFeedInputSchema,
        input,
      );
      const publishedSince =
        sinceDays === undefined
          ? undefined
          : new Date(deps.now().getTime() - sinceDays * DAY_MS).toISOString();
      const filter = { ...rest, publishedSince };
      const after = decodeCursor(cursor);
      const [rows, needsReplyCount] = await Promise.all([
        deps.posts.listFeed({ ...filter, needsReply, after, limit: limit + 1 }),
        deps.posts.countNeedingReply(filter),
      ]);
      const page = toPage(rows, limit, (post) => ({ timestamp: post.publishedAt, id: post.id }));
      return { ...page, needsReplyCount };
    },

    async getPost(input) {
      const { userId, postId } = parseInput(getPostInputSchema, input);
      const post = await deps.posts.findFeedPost(userId, postId);
      if (!post) throw new NotFoundError('post', postId);
      return post;
    },

    async triagePost(input) {
      const { userId, postId } = parseInput(triagePostInputSchema, input);
      const post = await deps.posts.markTriaged(userId, postId);
      if (!post) throw new NotFoundError('post', postId);
      return post;
    },
  };
}
