import {
  decodeCursor,
  listFeedInputSchema,
  NotFoundError,
  toPage,
  triagePostInputSchema,
  type FeedPage,
  type FeedPost,
  type ListFeedInput,
  type PostRepository,
  type TriagePostInput,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

export interface FeedService {
  /**
   * Posts from all of the user's accounts, newest first, optionally filtered.
   * Rejects with `InvalidCursorError` if the cursor did not come from this method.
   *
   * With `needsReply`, only posts with comments that are waiting for an answer. What
   * counts as one is described at `FeedPost.unansweredCount`.
   */
  listFeed(input: ListFeedInput): Promise<FeedPage>;

  /**
   * Marks the post's comments as handled without replying, so that it no longer needs a
   * reply until sync stores another comment. Repeating it is harmless.
   */
  triagePost(input: TriagePostInput): Promise<FeedPost>;
}

export function createFeedService(deps: { posts: PostRepository }): FeedService {
  return {
    async listFeed(input) {
      const { limit, cursor, needsReply, ...filter } = parseInput(listFeedInputSchema, input);
      const after = decodeCursor(cursor);
      const [rows, needsReplyCount] = await Promise.all([
        deps.posts.listFeed({ ...filter, needsReply, after, limit: limit + 1 }),
        deps.posts.countNeedingReply(filter),
      ]);
      const page = toPage(rows, limit, (post) => ({ timestamp: post.publishedAt, id: post.id }));
      return { ...page, needsReplyCount };
    },

    async triagePost(input) {
      const { userId, postId } = parseInput(triagePostInputSchema, input);
      const post = await deps.posts.markTriaged(userId, postId);
      if (!post) throw new NotFoundError('post', postId);
      return post;
    },
  };
}
