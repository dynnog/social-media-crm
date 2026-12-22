import {
  assertCanReply,
  decodeCursor,
  listCommentsInputSchema,
  NotFoundError,
  replyInputSchema,
  toPage,
  type AccountRepository,
  type AdapterRegistry,
  type CommentRepository,
  type ListCommentsInput,
  type Page,
  type PostRepository,
  type ReplyInput,
  type UnifiedComment,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

export interface CommentService {
  /** Stored comments on a post, oldest first. Nesting is given by `parentCommentId`. */
  listComments(input: ListCommentsInput): Promise<Page<UnifiedComment>>;

  /**
   * Publishes a reply from the chosen account and stores it. Rejects before
   * contacting the platform with `PlatformMismatchError` if the account is on
   * another platform, or `ReplyNotSupportedError` (which carries the post's
   * `externalUrl`) if the post can only be answered on the platform itself.
   */
  reply(input: ReplyInput): Promise<UnifiedComment>;
}

export function createCommentService(deps: {
  accounts: AccountRepository;
  posts: PostRepository;
  comments: CommentRepository;
  adapters: AdapterRegistry;
}): CommentService {
  return {
    async listComments(input) {
      const { userId, postId, limit, cursor } = parseInput(listCommentsInputSchema, input);
      const after = decodeCursor(cursor);
      if (!(await deps.posts.find(userId, postId))) throw new NotFoundError('post', postId);
      const rows = await deps.comments.listForPost({ userId, postId, after, limit: limit + 1 });
      return toPage(rows, limit, (row) => ({ timestamp: row.publishedAt, id: row.id }));
    },

    async reply(input) {
      const { userId, connectedAccountId, postId, parentCommentId, body } = parseInput(
        replyInputSchema,
        input,
      );
      const [account, post, parentComment] = await Promise.all([
        deps.accounts.find(userId, connectedAccountId),
        deps.posts.find(userId, postId),
        parentCommentId ? deps.comments.find(userId, parentCommentId) : null,
      ]);
      if (!account) throw new NotFoundError('account', connectedAccountId);
      if (!post) throw new NotFoundError('post', postId);
      if (parentCommentId && parentComment?.postId !== post.id) {
        throw new NotFoundError('comment', parentCommentId);
      }
      assertCanReply(account, post);

      const reply = await deps.adapters
        .get(post.platform)
        .postReply(account, { post, parentComment, body });
      await deps.comments.save(reply);
      return reply;
    },
  };
}
