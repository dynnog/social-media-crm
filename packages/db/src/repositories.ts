import {
  ConflictError,
  type AccountOverview,
  type ConnectedAccount,
  type CrmContact,
  type CrmContactHandle,
  type CursorPosition,
  type FeedPost,
  type Repositories,
  type StoredCredentials,
  type UnifiedComment,
  type UnifiedPost,
  type UsageDay,
} from '@social-crm/core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  lt,
  sql,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { CrmDatabase } from './client.js';
import {
  apiUsageLedger,
  connectedAccounts,
  crmContactHandles,
  crmContacts,
  metricSnapshots,
  oauthStates,
  replyOutbox,
  syncStates,
  unifiedComments,
  unifiedPosts,
} from './schema.js';

/** Contacts with this tag have their posts pulled into the watchlist. */
const WATCHLIST_TAG = 'watchlist';

/** In an upsert, Postgres leaves `xmax` at 0 only for rows it inserted. */
const wasInserted = sql<boolean>`(xmax = 0)`;

/** An upsert cannot touch the same row twice, so repeated items keep the last one. */
const uniqueById = <T extends { id: string }>(items: readonly T[]): T[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];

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

const toCredentialColumns = (credentials: StoredCredentials) => ({
  encryptedAccessToken: credentials.encryptedAccessToken,
  encryptedRefreshToken: credentials.encryptedRefreshToken,
  tokenExpiresAt: credentials.tokenExpiresAt ? new Date(credentials.tokenExpiresAt) : null,
});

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

const isDay = ({ userId, platform, day }: UsageDay) =>
  and(
    eq(apiUsageLedger.userId, userId),
    eq(apiUsageLedger.platform, platform),
    eq(apiUsageLedger.usageDate, day),
  );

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
          .select({ account: connectedAccounts, sync: syncStates })
          .from(connectedAccounts)
          .leftJoin(syncStates, eq(syncStates.connectedAccountId, connectedAccounts.id))
          .where(eq(connectedAccounts.userId, userId))
          .orderBy(asc(connectedAccounts.platform), asc(connectedAccounts.handle));
        return rows.map(
          ({ account, sync }): AccountOverview => ({
            ...toAccount(account),
            lastSync: sync && { at: sync.lastSyncedAt.toISOString(), status: sync.status },
          }),
        );
      },

      async findCredentials(accountId) {
        const [row] = await db
          .select()
          .from(connectedAccounts)
          .where(eq(connectedAccounts.id, accountId));
        if (!row?.encryptedAccessToken) return null;
        return {
          encryptedAccessToken: row.encryptedAccessToken,
          encryptedRefreshToken: row.encryptedRefreshToken,
          tokenExpiresAt: row.tokenExpiresAt?.toISOString() ?? null,
        };
      },

      async saveCredentials(accountId, credentials) {
        await db
          .update(connectedAccounts)
          .set(toCredentialColumns(credentials))
          .where(eq(connectedAccounts.id, accountId));
      },

      async setStatus(accountId, status) {
        await db
          .update(connectedAccounts)
          .set({ status })
          .where(eq(connectedAccounts.id, accountId));
      },

      async connect({ handle, displayName, ...account }, credentials) {
        const columns = {
          handle,
          displayName,
          status: 'active' as const,
          ...toCredentialColumns(credentials),
        };
        const saved = await db
          .insert(connectedAccounts)
          .values({ ...account, ...columns })
          .onConflictDoUpdate({
            target: [connectedAccounts.platform, connectedAccounts.platformAccountId],
            set: columns,
            setWhere: eq(connectedAccounts.userId, account.userId),
          })
          .returning({ id: connectedAccounts.id });
        if (saved.length === 0) {
          throw new ConflictError('Another user has already connected this account');
        }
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

      async saveMany(posts) {
        if (posts.length === 0) return 0;
        // Declared in order of closeness, so the smaller source is the closer one.
        const isCloser = sql`excluded.feed_source_type <= ${unifiedPosts.feedSourceType}`;
        const closer = (column: PgColumn, name: string) =>
          sql`case when ${isCloser} then excluded.${sql.identifier(name)} else ${column} end`;
        const rows = await db
          .insert(unifiedPosts)
          .values(
            uniqueById(posts).map((post) => ({ ...post, publishedAt: new Date(post.publishedAt) })),
          )
          .onConflictDoUpdate({
            target: [unifiedPosts.connectedAccountId, unifiedPosts.platformPostId],
            set: {
              feedSourceType: closer(unifiedPosts.feedSourceType, 'feed_source_type'),
              replyCapability: closer(unifiedPosts.replyCapability, 'reply_capability'),
              externalUrl: sql`excluded.external_url`,
              mediaType: sql`excluded.media_type`,
              mediaUrls: sql`excluded.media_urls`,
              title: sql`excluded.title`,
              body: sql`excluded.body`,
              authorHandle: sql`excluded.author_handle`,
              authorDisplayName: sql`excluded.author_display_name`,
            },
          })
          .returning({ isNew: wasInserted });
        return rows.filter((row) => row.isNew).length;
      },

      async saveMetrics(metrics) {
        if (metrics.length === 0) return;
        await db
          .insert(metricSnapshots)
          .values(
            uniqueById(metrics).map((row) => ({ ...row, capturedAt: new Date(row.capturedAt) })),
          )
          .onConflictDoNothing();
      },

      async latestCommentCounts(postIds) {
        if (postIds.length === 0) return new Map();
        const rows = await db
          .selectDistinctOn([metricSnapshots.postId], {
            postId: metricSnapshots.postId,
            comments: metricSnapshots.comments,
          })
          .from(metricSnapshots)
          .where(inArray(metricSnapshots.postId, [...postIds]))
          .orderBy(metricSnapshots.postId, desc(metricSnapshots.capturedAt));
        return new Map(
          rows.flatMap(({ postId, comments }) => (postId ? [[postId, comments] as const] : [])),
        );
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

      async saveMany(comments) {
        if (comments.length === 0) return 0;
        const batch = uniqueById(comments);
        const known = new Set(batch.map((comment) => comment.id));
        const missing = batch.flatMap(({ parentCommentId }) =>
          parentCommentId && !known.has(parentCommentId) ? [parentCommentId] : [],
        );
        if (missing.length > 0) {
          const stored = await db
            .select({ id: unifiedComments.id })
            .from(unifiedComments)
            .where(inArray(unifiedComments.id, missing));
          for (const { id } of stored) known.add(id);
        }
        const rows = await db
          .insert(unifiedComments)
          .values(
            batch.map(({ platform: _platform, publishedAt, parentCommentId, ...comment }) => ({
              ...comment,
              parentCommentId: parentCommentId && known.has(parentCommentId) ? parentCommentId : null,
              publishedAt: new Date(publishedAt),
            })),
          )
          .onConflictDoUpdate({
            target: [unifiedComments.postId, unifiedComments.platformCommentId],
            set: {
              body: sql`excluded.body`,
              authorHandle: sql`excluded.author_handle`,
              authorDisplayName: sql`excluded.author_display_name`,
              publishedAt: sql`excluded.published_at`,
              parentCommentId: sql`coalesce(excluded.parent_comment_id, ${unifiedComments.parentCommentId})`,
            },
          })
          .returning({ isNew: wasInserted });
        return rows.filter((row) => row.isNew).length;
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

      async listWatchedHandles(userId, platform) {
        const rows = await db
          .select({ handle: crmContactHandles.handle })
          .from(crmContactHandles)
          .innerJoin(crmContacts, eq(crmContacts.id, crmContactHandles.contactId))
          .where(
            and(
              eq(crmContactHandles.userId, userId),
              eq(crmContactHandles.platform, platform),
              sql`${WATCHLIST_TAG} = any(${crmContacts.tags})`,
            ),
          )
          .orderBy(asc(crmContactHandles.handle));
        return rows.map((row) => row.handle);
      },
    },

    outbox: {
      async find(userId, idempotencyKey) {
        const [row] = await db
          .select()
          .from(replyOutbox)
          .where(
            and(eq(replyOutbox.userId, userId), eq(replyOutbox.idempotencyKey, idempotencyKey)),
          );
        if (!row) return null;
        const { id, status, reply, connectedAccountId, postId, parentCommentId, body } = row;
        return { id, status, reply, connectedAccountId, postId, parentCommentId, body };
      },

      async claim(userId, idempotencyKey, request) {
        const [row] = await db
          .insert(replyOutbox)
          .values({ userId, idempotencyKey, ...request })
          .onConflictDoUpdate({
            target: [replyOutbox.userId, replyOutbox.idempotencyKey],
            set: { status: 'pending', errorCode: null, updatedAt: sql`now()` },
            setWhere: eq(replyOutbox.status, 'failed'),
          })
          .returning({ id: replyOutbox.id });
        return row?.id ?? null;
      },

      async markSent(id, reply) {
        await db
          .update(replyOutbox)
          .set({
            status: 'sent_upstream',
            reply,
            platformCommentId: reply.platformCommentId,
            updatedAt: sql`now()`,
          })
          .where(eq(replyOutbox.id, id));
      },

      async markCompleted(id) {
        await db
          .update(replyOutbox)
          .set({ status: 'completed', updatedAt: sql`now()` })
          .where(eq(replyOutbox.id, id));
      },

      async markFailed(id, errorCode) {
        await db
          .update(replyOutbox)
          .set({ status: 'failed', errorCode, updatedAt: sql`now()` })
          .where(eq(replyOutbox.id, id));
      },
    },

    oauthStates: {
      async save({ expiresAt, ...login }, now) {
        await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date(now)));
        await db.insert(oauthStates).values({ ...login, expiresAt: new Date(expiresAt) });
      },

      async take(stateHash) {
        const [row] = await db
          .delete(oauthStates)
          .where(eq(oauthStates.stateHash, stateHash))
          .returning();
        if (!row) return null;
        const { createdAt: _createdAt, expiresAt, ...login } = row;
        return { ...login, expiresAt: expiresAt.toISOString() };
      },
    },

    usage: {
      async reserve(day, wanted, minimum, cap) {
        await db
          .insert(apiUsageLedger)
          .values({ userId: day.userId, platform: day.platform, usageDate: day.day })
          .onConflictDoNothing();
        return db.transaction(async (tx) => {
          // Locked, so that two reservations cannot both see the same remainder.
          const [row] = await tx
            .select({ reads: apiUsageLedger.reads })
            .from(apiUsageLedger)
            .where(isDay(day))
            .for('update');
          const granted = Math.min(wanted, cap - (row?.reads ?? 0));
          if (granted < minimum || granted <= 0) return null;
          await tx
            .update(apiUsageLedger)
            .set({ reads: sql`${apiUsageLedger.reads} + ${granted}` })
            .where(isDay(day));
          return granted;
        });
      },

      async release(day, reads) {
        if (reads <= 0) return;
        await db
          .update(apiUsageLedger)
          .set({ reads: sql`greatest(${apiUsageLedger.reads} - ${reads}, 0)` })
          .where(isDay(day));
      },

      async get(day) {
        const [row] = await db
          .select({ reads: apiUsageLedger.reads })
          .from(apiUsageLedger)
          .where(isDay(day));
        return row?.reads ?? 0;
      },
    },

    syncStates: {
      async find(accountId) {
        const [row] = await db
          .select({ newestPostIds: syncStates.newestPostIds })
          .from(syncStates)
          .where(eq(syncStates.connectedAccountId, accountId));
        return row ?? null;
      },

      async save(accountId, { at, ...state }) {
        const columns = { ...state, lastSyncedAt: new Date(at) };
        await db
          .insert(syncStates)
          .values({ connectedAccountId: accountId, ...columns })
          .onConflictDoUpdate({ target: syncStates.connectedAccountId, set: columns });
      },
    },
  };
}
