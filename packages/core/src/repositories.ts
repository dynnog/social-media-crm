import type { CursorPosition } from './pagination.js';
import type {
  ConnectedAccount,
  CrmContact,
  CrmContactHandle,
  FeedPost,
  FeedSourceType,
  Platform,
  UnifiedComment,
  UnifiedPost,
} from './types.js';

/**
 * Storage ports. Services depend on these; `packages/db` implements them.
 *
 * Every lookup takes the `userId` and must return nothing for another user's
 * data. List methods return at most `limit` rows after the `after` position.
 */

export interface PositionQuery {
  limit: number;
  after: CursorPosition | null;
}

export interface FeedQuery extends PositionQuery {
  userId: string;
  platforms?: readonly Platform[] | undefined;
  connectedAccountIds?: readonly string[] | undefined;
  feedSourceTypes?: readonly FeedSourceType[] | undefined;
}

export interface AccountRepository {
  /** Ordered by platform, then handle. */
  list(userId: string): Promise<ConnectedAccount[]>;
  find(userId: string, accountId: string): Promise<ConnectedAccount | null>;
}

export interface PostRepository {
  find(userId: string, postId: string): Promise<UnifiedPost | null>;
  /** Ordered by `(publishedAt DESC, id DESC)`. */
  listFeed(query: FeedQuery): Promise<FeedPost[]>;
}

export interface CommentRepository {
  find(userId: string, commentId: string): Promise<UnifiedComment | null>;
  /** Ordered by `(publishedAt ASC, id ASC)`. */
  listForPost(
    query: PositionQuery & { userId: string; postId: string },
  ): Promise<UnifiedComment[]>;
  save(comment: UnifiedComment): Promise<void>;
}

export interface NewContact {
  userId: string;
  displayName: string;
  notes: string;
  tags: string[];
  handles: CrmContactHandle[];
}

export interface ContactRepository {
  /** Rejects with `ConflictError` if the user already has a contact with one of the handles. */
  create(contact: NewContact): Promise<CrmContact>;
  find(userId: string, contactId: string): Promise<CrmContact | null>;
  findByHandle(userId: string, handle: CrmContactHandle): Promise<CrmContact | null>;
  /** Ordered by `(createdAt DESC, id DESC)`. */
  list(query: PositionQuery & { userId: string }): Promise<CrmContact[]>;
}

export interface Repositories {
  accounts: AccountRepository;
  posts: PostRepository;
  comments: CommentRepository;
  contacts: ContactRepository;
}
