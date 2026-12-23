import {
  assertCanReply,
  assertParentOnPost,
  AuthExpiredError,
  type PageQuery,
  type PlatformAdapter,
  type PostPage,
  type PostQuery,
  type PostReplyRequest,
} from '../adapter.js';
import { NotFoundError, PlatformMismatchError } from '../errors.js';
import { stableId } from '../ids.js';
import { paginateInMemory, type CursorPosition } from '../pagination.js';
import { replyCapabilityFor } from '../reply-policy.js';
import type {
  ConnectedAccount,
  FeedSourceType,
  IsoTimestamp,
  MediaType,
  MetricSnapshot,
  Page,
  Platform,
  UnifiedComment,
  UnifiedPost,
} from '../types.js';

/** The mocks' fixed clock. By default nothing in them reads real time or randomness. */
export const MOCK_NOW: IsoTimestamp = '2026-01-15T12:00:00.000Z';

export interface MockAuthor {
  handle: string;
  name: string;
}

export interface CommentFixture {
  key: string;
  /** `self` is the connected account. */
  author: MockAuthor | 'self';
  body: string;
  minutesAfterPost: number;
  replies?: readonly CommentFixture[];
}

export interface PostFixture {
  key: string;
  source: FeedSourceType;
  author: MockAuthor | 'self';
  mediaType: MediaType;
  body: string;
  minutesAgo: number;
  likes: number;
  comments?: readonly CommentFixture[];
}

export interface MockAdapterOptions {
  /** Clock for sent replies. Defaults to one minute after another from `MOCK_NOW`. */
  now?: () => Date;
}

const minutesFrom = (base: IsoTimestamp, minutes: number): IsoTimestamp =>
  new Date(Date.parse(base) + minutes * 60_000).toISOString();

const byPublishedAt = (row: { publishedAt: IsoTimestamp; id: string }): CursorPosition => ({
  timestamp: row.publishedAt,
  id: row.id,
});

/** Everything the mocks share. Subclasses supply fixtures, URLs and platform reply rules. */
export abstract class MockAdapter implements PlatformAdapter {
  abstract readonly platforms: readonly Platform[];

  /** Replies sent through this instance, so a later fetch returns them. */
  readonly #sentReplies: UnifiedComment[] = [];
  readonly #now: (() => Date) | undefined;

  constructor(options: MockAdapterOptions = {}) {
    this.#now = options.now;
  }

  protected abstract fixturesFor(account: ConnectedAccount): readonly PostFixture[];
  protected abstract postUrl(platform: Platform, authorHandle: string, postId: string): string;

  async fetchPosts(account: ConnectedAccount, query: PostQuery): Promise<PostPage> {
    this.assertUsable(account);
    const posts = this.fixturesFor(account)
      .filter((fixture) => fixture.source === query.sourceType)
      .map((fixture) => this.toPost(account, fixture))
      .filter((post) => !query.watchedHandle || post.authorHandle === query.watchedHandle)
      .filter((post) => !query.since || post.publishedAt >= query.since);
    const page = paginateInMemory(posts, query, 'desc', byPublishedAt);
    return { ...page, metrics: page.items.map((post) => this.metricsFor(account, post)) };
  }

  async fetchComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    query: PageQuery,
  ): Promise<Page<UnifiedComment>> {
    this.assertUsable(account);
    const fixture = this.locate(account, post);
    const comments = [
      ...this.toComments(account, post, fixture.comments ?? [], null),
      ...this.#sentReplies.filter((reply) => reply.postId === post.id),
    ];
    return paginateInMemory(comments, query, 'asc', byPublishedAt);
  }

  async postReply(account: ConnectedAccount, request: PostReplyRequest): Promise<UnifiedComment> {
    this.assertUsable(account);
    const { post, parentComment = null, body } = request;
    assertCanReply(account, post);
    assertParentOnPost(parentComment, post);
    const sequence = this.#sentReplies.length + 1;
    const publishedAt = this.#now?.().toISOString() ?? minutesFrom(MOCK_NOW, sequence);
    // Time and body are in the id so a restarted mock does not reuse the id of a stored reply.
    const platformCommentId = `mock_reply_${stableId('comment', account.id, post.id, parentComment?.id ?? '', body, publishedAt, String(sequence))}`;
    const reply: UnifiedComment = {
      id: stableId('comment', post.id, platformCommentId),
      postId: post.id,
      parentCommentId: parentComment?.id ?? null,
      platform: post.platform,
      platformCommentId,
      body,
      authorHandle: account.handle,
      authorDisplayName: account.displayName,
      isOwn: true,
      publishedAt,
    };
    this.#sentReplies.push(reply);
    return reply;
  }

  private metricsFor(account: ConnectedAccount, post: UnifiedPost): MetricSnapshot {
    const fixture = this.locate(account, post);
    return {
      id: stableId('metric', post.id, MOCK_NOW),
      connectedAccountId: account.id,
      postId: post.id,
      capturedAt: MOCK_NOW,
      likes: fixture.likes,
      comments: this.toComments(account, post, fixture.comments ?? [], null).length,
      // The official APIs report reach only for the account's own posts.
      shares: fixture.source === 'owned' ? Math.floor(fixture.likes / 10) : null,
      views: fixture.source === 'owned' ? fixture.likes * 25 : null,
      followers: null,
    };
  }

  private assertUsable(account: ConnectedAccount): void {
    if (!this.platforms.includes(account.platform)) {
      throw new PlatformMismatchError(account.platform, this.platforms);
    }
    const tokenExpired = account.tokenExpiresAt !== null && account.tokenExpiresAt <= MOCK_NOW;
    if (account.status !== 'active' || tokenExpired) {
      throw new AuthExpiredError(account.platform, account.id);
    }
  }

  private locate(account: ConnectedAccount, post: UnifiedPost): PostFixture {
    const fixture = this.fixturesFor(account).find(
      (candidate) => this.toPost(account, candidate).id === post.id,
    );
    if (!fixture) throw new NotFoundError('post', post.id);
    return fixture;
  }

  private toPost(account: ConnectedAccount, fixture: PostFixture): UnifiedPost {
    const author = this.resolveAuthor(account, fixture.author);
    // Watchlist posts are public, so two accounts watching the same creator see the same post id.
    const platformPostId =
      fixture.source === 'watchlist'
        ? `${account.platform}_${fixture.key}`
        : `${account.platformAccountId}_${fixture.key}`;
    return {
      id: stableId('post', account.id, platformPostId),
      connectedAccountId: account.id,
      platform: account.platform,
      platformPostId,
      feedSourceType: fixture.source,
      replyCapability: replyCapabilityFor(fixture.source),
      externalUrl: this.postUrl(account.platform, author.handle, platformPostId),
      mediaType: fixture.mediaType,
      mediaUrls:
        fixture.mediaType === 'text' ? [] : [`https://media.example.com/${platformPostId}`],
      title: null,
      body: fixture.body,
      authorHandle: author.handle,
      authorDisplayName: author.name,
      publishedAt: minutesFrom(MOCK_NOW, -fixture.minutesAgo),
    };
  }

  private toComments(
    account: ConnectedAccount,
    post: UnifiedPost,
    fixtures: readonly CommentFixture[],
    parentCommentId: string | null,
  ): UnifiedComment[] {
    return fixtures.flatMap((fixture) => {
      const author = this.resolveAuthor(account, fixture.author);
      const platformCommentId = `${post.platformPostId}_${fixture.key}`;
      const comment: UnifiedComment = {
        id: stableId('comment', post.id, platformCommentId),
        postId: post.id,
        parentCommentId,
        platform: post.platform,
        platformCommentId,
        body: fixture.body,
        authorHandle: author.handle,
        authorDisplayName: author.name,
        isOwn: fixture.author === 'self',
        publishedAt: minutesFrom(post.publishedAt, fixture.minutesAfterPost),
      };
      return [comment, ...this.toComments(account, post, fixture.replies ?? [], comment.id)];
    });
  }

  private resolveAuthor(account: ConnectedAccount, author: MockAuthor | 'self'): MockAuthor {
    return author === 'self' ? { handle: account.handle, name: account.displayName } : author;
  }
}
