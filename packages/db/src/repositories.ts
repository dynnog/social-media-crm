import {
  ConflictError,
  type ConnectedAccount,
  type CrmContact,
  type CrmContactHandle,
  type CursorPosition,
  type FeedPost,
  type Repositories,
  type UnifiedComment,
  type UnifiedPost,
} from '@social-crm/core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  sql,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { CrmDatabase } from './client.js';
import {
  connectedAccounts,
  crmContactHandles,
  crmContacts,
  metricSnapshots,
  unifiedComments,
  unifiedPosts,
} from './schema.js';

/** Row comparison against a cursor; matches the `(timestamp, id)` sort order and indexes. */
function beyond(
  columns: { timestamp: PgColumn; id: PgColumn },
  after: CursorPosition | null,
  direction: 'asc' | 'desc',
): SQL | undefined {
  if (!after) return undefined;
  const operator = sql.raw(direction === 'asc' ? '>' : '<');
  return sql`(${columns.timestamp}, ${columns.id}) ${operator} (${after.timestamp}::timestamptz, ${after.id}::uuid)`;
}

function toAccount(row: InferSelectModel<typeof connectedAccounts>): ConnectedAccount {
  return {
    id: row.id,
    userId: row.userId,
    platform: row.platform,
    platformAccountId: row.platformAccountId,
    handle: row.handle,
    displayName: row.displayName,
    status: row.status,
    tokenExpiresAt: row.tokenExpiresAt?.toISOString() ?? null,
  };
}

function toPost(row: InferSelectModel<typeof unifiedPosts>): UnifiedPost {
  const { createdAt: _createdAt, publishedAt, ...post } = row;
  return { ...post, publishedAt: publishedAt.toISOString() };
}

function toComment(row: {
  comment: InferSelectModel<typeof unifiedComments>;
  platform: UnifiedComment['platform'];
}): UnifiedComment {
  const { createdAt: _createdAt, publishedAt, ...comment } = row.comment;
  return { ...comment, platform: row.platform, publishedAt: publishedAt.toISOString() };
}

/** Drizzle wraps driver errors, so look for Postgres's unique_violation down the cause chain. */
function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && current.code === '23505') return true;
  }
  return false;
}

export function createRepositories(db: CrmDatabase): Repositories {
  const selectComments = () =>
    db
      .select({ comment: getTableColumns(unifiedComments), platform: unifiedPosts.platform })
      .from(unifiedComments)
      .innerJoin(unifiedPosts, eq(unifiedPosts.id, unifiedComments.postId))
      .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
      .$dynamic();

  async function withHandles(
    rows: InferSelectModel<typeof crmContacts>[],
  ): Promise<CrmContact[]> {
    if (rows.length === 0) return [];
    const handleRows = await db
      .select()
      .from(crmContactHandles)
      .where(
        inArray(
          crmContactHandles.contactId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(crmContactHandles.platform), asc(crmContactHandles.handle));
    const byContact = Map.groupBy(handleRows, (row) => row.contactId);
    return rows.map((row) => ({
      ...row,
      handles: (byContact.get(row.id) ?? []).map(({ platform, handle }) => ({ platform, handle })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async function withEngagement(posts: UnifiedPost[]): Promise<FeedPost[]> {
    if (posts.length === 0) return [];
    const ids = posts.map((post) => post.id);
    const [counts, snapshots] = await Promise.all([
      db
        .select({ postId: unifiedComments.postId, total: count() })
        .from(unifiedComments)
        .where(inArray(unifiedComments.postId, ids))
        .groupBy(unifiedComments.postId),
      db
        .selectDistinctOn([metricSnapshots.postId], {
          postId: metricSnapshots.postId,
          likes: metricSnapshots.likes,
          shares: metricSnapshots.shares,
          views: metricSnapshots.views,
        })
        .from(metricSnapshots)
        .where(inArray(metricSnapshots.postId, ids))
        .orderBy(metricSnapshots.postId, desc(metricSnapshots.capturedAt)),
    ]);
    const countByPost = new Map(counts.map((row) => [row.postId, row.total]));
    const metricsByPost = new Map(
      snapshots.map(({ postId, ...metrics }) => [postId, metrics] as const),
    );
    return posts.map((post) => ({
      ...post,
      commentCount: countByPost.get(post.id) ?? 0,
      metrics: metricsByPost.get(post.id) ?? null,
    }));
  }

  async function findContact(where: SQL | undefined): Promise<CrmContact | null> {
    const rows = await db.select().from(crmContacts).where(where).limit(1);
    const [contact] = await withHandles(rows);
    return contact ?? null;
  }

  return {
    accounts: {
      async list(userId) {
        const rows = await db
          .select()
          .from(connectedAccounts)
          .where(eq(connectedAccounts.userId, userId))
          .orderBy(asc(connectedAccounts.platform), asc(connectedAccounts.handle));
        return rows.map(toAccount);
      },

      async find(userId, accountId) {
        const [row] = await db
          .select()
          .from(connectedAccounts)
          .where(and(eq(connectedAccounts.id, accountId), eq(connectedAccounts.userId, userId)));
        return row ? toAccount(row) : null;
      },
    },

    posts: {
      async find(userId, postId) {
        const [row] = await db
          .select(getTableColumns(unifiedPosts))
          .from(unifiedPosts)
          .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
          .where(and(eq(unifiedPosts.id, postId), eq(connectedAccounts.userId, userId)));
        return row ? toPost(row) : null;
      },

      async listFeed(query) {
        const rows = await db
          .select(getTableColumns(unifiedPosts))
          .from(unifiedPosts)
          .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
          .where(
            and(
              eq(connectedAccounts.userId, query.userId),
              query.platforms && inArray(unifiedPosts.platform, query.platforms),
              query.connectedAccountIds &&
                inArray(unifiedPosts.connectedAccountId, query.connectedAccountIds),
              query.feedSourceTypes && inArray(unifiedPosts.feedSourceType, query.feedSourceTypes),
              beyond(
                { timestamp: unifiedPosts.publishedAt, id: unifiedPosts.id },
                query.after,
                'desc',
              ),
            ),
          )
          .orderBy(desc(unifiedPosts.publishedAt), desc(unifiedPosts.id))
          .limit(query.limit);
        return withEngagement(rows.map(toPost));
      },
    },

    comments: {
      async find(userId, commentId) {
        const [row] = await selectComments().where(
          and(eq(unifiedComments.id, commentId), eq(connectedAccounts.userId, userId)),
        );
        return row ? toComment(row) : null;
      },

      async listForPost(query) {
        const rows = await selectComments()
          .where(
            and(
              eq(unifiedComments.postId, query.postId),
              eq(connectedAccounts.userId, query.userId),
              beyond(
                { timestamp: unifiedComments.publishedAt, id: unifiedComments.id },
                query.after,
                'asc',
              ),
            ),
          )
          .orderBy(asc(unifiedComments.publishedAt), asc(unifiedComments.id))
          .limit(query.limit);
        return rows.map(toComment);
      },

      async save(comment) {
        const { platform: _platform, publishedAt, ...row } = comment;
        await db
          .insert(unifiedComments)
          .values({ ...row, publishedAt: new Date(publishedAt) })
          .onConflictDoUpdate({
            target: [unifiedComments.postId, unifiedComments.platformCommentId],
            set: { body: row.body, authorDisplayName: row.authorDisplayName },
          });
      },
    },

    contacts: {
      async create({ handles, ...contact }) {
        try {
          return await db.transaction(async (tx) => {
            const [row] = await tx.insert(crmContacts).values(contact).returning();
            if (!row) throw new Error('Insert returned no contact');
            if (handles.length > 0) {
              await tx
                .insert(crmContactHandles)
                .values(
                  handles.map((handle) => ({ ...handle, contactId: row.id, userId: row.userId })),
                );
            }
            return {
              ...row,
              handles,
              createdAt: row.createdAt.toISOString(),
              updatedAt: row.updatedAt.toISOString(),
            };
          });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          throw new ConflictError('A contact with one of these handles already exists', {
            cause: error,
          });
        }
      },

      find(userId, contactId) {
        return findContact(and(eq(crmContacts.id, contactId), eq(crmContacts.userId, userId)));
      },

      async findByHandle(userId, { platform, handle }: CrmContactHandle) {
        const [match] = await db
          .select({ contactId: crmContactHandles.contactId })
          .from(crmContactHandles)
          .where(
            and(
              eq(crmContactHandles.userId, userId),
              eq(crmContactHandles.platform, platform),
              eq(crmContactHandles.handle, handle),
            ),
          );
        return match ? findContact(eq(crmContacts.id, match.contactId)) : null;
      },

      async list(query) {
        const rows = await db
          .select()
          .from(crmContacts)
          .where(
            and(
              eq(crmContacts.userId, query.userId),
              beyond({ timestamp: crmContacts.createdAt, id: crmContacts.id }, query.after, 'desc'),
            ),
          )
          .orderBy(desc(crmContacts.createdAt), desc(crmContacts.id))
          .limit(query.limit);
        return withHandles(rows);
      },
    },
  };
}
