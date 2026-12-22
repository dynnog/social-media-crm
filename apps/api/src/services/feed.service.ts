import {
  decodeCursor,
  listFeedInputSchema,
  toPage,
  type ListFeedInput,
  type Page,
  type PostRepository,
  type UnifiedPost,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

export interface FeedService {
  /**
   * Posts from all of the user's accounts, newest first, optionally filtered.
   * Rejects with `InvalidCursorError` if the cursor did not come from this method.
   */
  listFeed(input: ListFeedInput): Promise<Page<UnifiedPost>>;
}

export function createFeedService(deps: { posts: PostRepository }): FeedService {
  return {
    async listFeed(input) {
      const { limit, cursor, ...filters } = parseInput(listFeedInputSchema, input);
      const rows = await deps.posts.listFeed({
        ...filters,
        after: decodeCursor(cursor),
        limit: limit + 1,
      });
      return toPage(rows, limit, (post) => ({ timestamp: post.publishedAt, id: post.id }));
    },
  };
}
