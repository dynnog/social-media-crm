import {
  assertCanReply,
  AuthExpiredError,
  ConflictError,
  decodeCursor,
  DomainError,
  findLink,
  listCommentsInputSchema,
  listUnansweredInputSchema,
  manualReplyUrl,
  NotFoundError,
  replyInputSchema,
  ReplyLinkBlockedError,
  ReplyOutcomeUnknownError,
  toPage,
  UNKNOWN_HANDLE,
  type AccountRepository,
  type AdapterRegistry,
  type CommentRepository,
  type CommentThread,
  type ContactRepository,
  type ListCommentsInput,
  type ListUnansweredInput,
  type PostRepository,
  type ReplyAttempt,
  type ReplyInput,
  type ReplyOutboxRepository,
  type ReplyRequest,
  type ThreadComment,
  type UnifiedComment,
  type UnifiedPost,
  type UsageRepository,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';
import type { PlanService } from './plan.service.js';
import { createXBudget } from './x-budget.js';

export interface CommentService {
  /**
   * Stored comments on a post, oldest first, with the contacts who wrote them, and how
   * the post can be answered. Nesting is given by `parentCommentId`.
   */
  listComments(input: ListCommentsInput): Promise<CommentThread>;

  /**
   * The newest comments on a post that still need a reply, by the rule at
   * `FeedPost.unansweredCount`. Empty if there is no such post.
   */
  listUnanswered(input: ListUnansweredInput): Promise<ThreadComment[]>;

  /**
   * Publishes a reply from the chosen account and stores it. Rejects before
   * contacting the platform with `PlatformMismatchError` if the account is on
   * another platform, or `ReplyNotSupportedError` (which carries the post's
   * `externalUrl`) if the post can only be answered on the platform itself, or
   * `ReplyLinkBlockedError` if it is an X reply with a link and those are turned off, or
   * `PlanLimitError` if the user's plan no longer covers the account.
   *
   * Calling again with the same `idempotencyKey` never publishes twice. If the
   * reply is already out, it returns that reply, first storing it if that failed
   * before. If it is not known whether it is out, it rejects with
   * `ReplyOutcomeUnknownError`.
   *
   * This also counts as an interaction with the contact who was answered: the author of
   * the parent comment, or else the author of the post.
   */
  replyToPost(input: ReplyInput): Promise<UnifiedComment>;
}

export function createCommentService(deps: {
  accounts: AccountRepository;
  posts: PostRepository;
  comments: CommentRepository;
  contacts: ContactRepository;
  outbox: ReplyOutboxRepository;
  adapters: AdapterRegistry;
  usage: UsageRepository;
  plans: PlanService;
  now: () => Date;
  reportError: (error: unknown) => void;
}): CommentService {
  const { outbox, plans } = deps;
  /**
   * Published replies that the outbox could not record. If the database fails at
   * that moment, a retry still finds the reply here.
   */
  const unrecorded = new Map<string, UnifiedComment>();

  /** The reply is already public and recorded, so nothing here may fail it. */
  async function noteInteraction(
    userId: string,
    reply: UnifiedComment,
    parentCommentId: string | null,
  ): Promise<void> {
    const contactBehind = async (item: UnifiedComment | UnifiedPost | null) =>
      item && item.authorHandle !== UNKNOWN_HANDLE
        ? deps.contacts.findByHandle(userId, {
            platform: item.platform,
            handle: item.authorHandle,
          })
        : null;
    try {
      const parent = parentCommentId && (await deps.comments.find(userId, parentCommentId));
      const contact =
        (parent && !parent.isOwn && (await contactBehind(parent))) ||
        (await contactBehind(await deps.posts.find(userId, reply.postId)));
      if (contact) await deps.contacts.recordInteraction(userId, contact.id, reply.publishedAt);
    } catch (error) {
      deps.reportError(error);
    }
  }

  async function record(
    userId: string,
    attemptId: string,
    reply: UnifiedComment,
    { parentCommentId }: ReplyRequest,
  ): Promise<UnifiedComment> {
    unrecorded.set(attemptId, reply);
    await outbox.markSent(userId, attemptId, reply);
    unrecorded.delete(attemptId);
    await deps.comments.saveMany(userId, [reply]);
    await outbox.markCompleted(userId, attemptId);
    await noteInteraction(userId, reply, parentCommentId);
    return reply;
  }

  /** Finishes an earlier attempt without publishing. `null` means it may be tried again. */
  async function resume(
    userId: string,
    attempt: ReplyAttempt,
    request: ReplyRequest,
  ): Promise<UnifiedComment | null> {
    if (
      attempt.postId !== request.postId ||
      attempt.connectedAccountId !== request.connectedAccountId ||
      attempt.parentCommentId !== request.parentCommentId ||
      attempt.body !== request.body
    ) {
      throw new ConflictError('This idempotency key was already used for a different reply');
    }
    if (attempt.status === 'failed') return null;
    if (attempt.status === 'completed' && attempt.reply) {
      return (await deps.comments.find(userId, attempt.reply.id)) ?? attempt.reply;
    }
    const reply = attempt.reply ?? unrecorded.get(attempt.id);
    if (reply) return record(userId, attempt.id, reply, request);
    const post = await deps.posts.find(userId, attempt.postId);
    if (!post) throw new NotFoundError('post', attempt.postId);
    throw new ReplyOutcomeUnknownError(post);
  }

  return {
    async listComments(input) {
      const { userId, postId, limit, cursor } = parseInput(listCommentsInputSchema, input);
      const after = decodeCursor(cursor);
      const post = await deps.posts.find(userId, postId);
      if (!post) throw new NotFoundError('post', postId);
      const [rows, unanswered] = await Promise.all([
        deps.comments.listForPost({ userId, postId, after, limit: limit + 1 }),
        deps.posts.countUnanswered(userId, [postId]),
      ]);
      return {
        ...toPage(rows, limit, (row) => ({ timestamp: row.publishedAt, id: row.id })),
        unansweredCount: unanswered.get(postId) ?? 0,
        reply: {
          capability: post.replyCapability,
          connectedAccountId: post.connectedAccountId,
          externalUrl: post.externalUrl,
          manualReplyUrl: manualReplyUrl(post),
        },
      };
    },

    async listUnanswered(input) {
      const { userId, postId, limit } = parseInput(listUnansweredInputSchema, input);
      const { newest } = await deps.posts.listUnanswered(userId, limit, postId);
      return newest.map(({ comment }) => comment);
    },

    async replyToPost(input) {
      const {
        userId,
        idempotencyKey = crypto.randomUUID(),
        ...fields
      } = parseInput(replyInputSchema, input);
      const request: ReplyRequest = { ...fields, parentCommentId: fields.parentCommentId ?? null };
      const { connectedAccountId, postId, parentCommentId, body } = request;

      const earlier = await outbox.find(userId, idempotencyKey);
      const settled = earlier && (await resume(userId, earlier, request));
      if (settled) return settled;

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
      const quotas = await plans.limitsOf(userId);
      await plans.assertUsable(account, quotas);
      const link = post.platform === 'x' && !quotas.xReplyLinks ? findLink(body) : null;
      if (link !== null) throw new ReplyLinkBlockedError(link);

      const adapter = deps.adapters.get(post.platform);

      // From here until the outcome is recorded, the attempt is `pending` and any
      // retry is refused. That includes a crash of this process.
      const attemptId = await outbox.claim(userId, idempotencyKey, request);
      if (!attemptId) throw new ReplyOutcomeUnknownError(post);
      let reply: UnifiedComment;
      try {
        // Only the limit for the month matters here, because one reply is no runaway sync.
        const { perMonth } = quotas.xSpend;
        const budget =
          post.platform === 'x'
            ? createXBudget({
                usage: deps.usage,
                account,
                limits: { perMonth, perSync: perMonth },
                now: deps.now,
              })
            : undefined;
        reply = await adapter.postReply(account, { post, parentComment, body, budget });
      } catch (error) {
        const isDefinite =
          error instanceof DomainError && !(error instanceof ReplyOutcomeUnknownError);
        if (!isDefinite) {
          throw error instanceof ReplyOutcomeUnknownError
            ? error
            : new ReplyOutcomeUnknownError(post, { cause: error });
        }
        await outbox.markFailed(userId, attemptId, error.code);
        if (error instanceof AuthExpiredError) {
          await deps.accounts.setStatus(userId, account.id, 'expired');
        }
        throw error;
      }
      return record(userId, attemptId, reply, request);
    },
  };
}
