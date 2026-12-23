import {
  ConflictError,
  HandleTakenError,
  NEVER_INTERACTED,
  WATCHLIST_TAG,
  type AccountOverview,
  type ConnectedAccount,
  type ContactSummary,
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
  exists,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  lt,
  or,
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

/** In an upsert, Postgres leaves `xmax` at 0 only for rows it inserted. */
const wasInserted = sql<boolean>`(xmax = 0)`;

function onlyContact([contact]: CrmContact[]): CrmContact {
  if (!contact) throw new Error('The saved contact was not returned');
  return contact;
}

/** An upsert cannot touch the same row twice, so repeated items keep the last one. */
const uniqueById = <T extends { id: string }>(items: readonly T[]): T[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];

/** Row comparison against a cursor; matches the `(timestamp, id)` sort order and indexes. */
function beyond(
  columns: { timestamp: PgColumn | SQL; id: PgColumn },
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

/** For `ilike`, with the text's own wildcards taken literally. */
const containing = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

const hasTag = (tag: string): SQL => sql`${tag} = any(${crmContacts.tags})`;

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
    source: Pick<CrmDatabase, 'select'> = db,
  ): Promise<CrmContact[]> {
    if (rows.length === 0) return [];
    const handleRows = await source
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
      lastInteractionAt: row.lastInteractionAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /** The contacts behind a page of posts, by author, in one query. */
  async function findAuthors(
    userId: string,
    posts: UnifiedPost[],
  ): Promise<(post: UnifiedPost) => ContactSummary | null> {
    const keyOf = (platform: string, handle: string) => `${platform}:${handle}`;
    const rows = await db
      .select({
        platform: crmContactHandles.platform,
        handle: crmContactHandles.handle,
        contact: {
          id: crmContacts.id,
          displayName: crmContacts.displayName,
          tags: crmContacts.tags,
        },
      })
      .from(crmContactHandles)
      .innerJoin(crmContacts, eq(crmContacts.id, crmContactHandles.contactId))
      .where(
        and(
          eq(crmContactHandles.userId, userId),
          inArray(crmContactHandles.handle, [...new Set(posts.map((post) => post.authorHandle))]),
        ),
      );
    const byAuthor = new Map(rows.map((row) => [keyOf(row.platform, row.handle), row.contact]));
    return (post) => byAuthor.get(keyOf(post.platform, post.authorHandle)) ?? null;
  }

  async function toFeedPosts(userId: string, posts: UnifiedPost[]): Promise<FeedPost[]> {
    if (posts.length === 0) return [];
    const ids = posts.map((post) => post.id);
    const [contactOf, counts, snapshots] = await Promise.all([
      findAuthors(userId, posts),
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
      contact: contactOf(post),
    }));
  }

  /** Matches posts by one of the contact's handles. */
  const isAuthor = (userId: string, contactId: string) =>
    exists(
      db
        .select({ id: crmContactHandles.id })
        .from(crmContactHandles)
        .where(
          and(
            eq(crmContactHandles.contactId, contactId),
            eq(crmContactHandles.userId, userId),
            eq(crmContactHandles.platform, unifiedPosts.platform),
            eq(crmContactHandles.handle, unifiedPosts.authorHandle),
          ),
        ),
    );

  const isContact = (userId: string, contactId: string) =>
    and(eq(crmContacts.id, contactId), eq(crmContacts.userId, userId));

  async function insertHandles(
    tx: Pick<CrmDatabase, 'insert'>,
    { id: contactId, userId }: { id: string; userId: string },
    handles: readonly CrmContactHandle[],
  ): Promise<void> {
    if (handles.length === 0) return;
    await tx
      .insert(crmContactHandles)
      .values(handles.map(({ platform, handle }) => ({ platform, handle, contactId, userId })));
  }

  /** Runs a write, turning a handle that is already in use into an error that names its owner. */
  async function claimingHandles<T>(
    { userId, contactId }: { userId: string; contactId?: string },
    handles: readonly CrmContactHandle[],
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      for (const handle of handles) {
        const owner = await findByHandle(userId, handle);
        // The write was undone, so the contact itself still has the handles it had.
        if (owner && owner.id !== contactId) {
          throw new HandleTakenError(handle, owner, { cause: error });
        }
      }
      throw new ConflictError('Another contact has just been given one of these handles', {
        cause: error,
      });
    }
  }

  async function findContact(where: SQL | undefined): Promise<CrmContact | null> {
    const rows = await db.select().from(crmContacts).where(where).limit(1);
    const [contact] = await withHandles(rows);
    return contact ?? null;
  }

  async function findByHandle(
    userId: string,
    { platform, handle }: CrmContactHandle,
  ): Promise<CrmContact | null> {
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
              query.contactId ? isAuthor(query.userId, query.contactId) : undefined,
              beyond(
                { timestamp: unifiedPosts.publishedAt, id: unifiedPosts.id },
                query.after,
                'desc',
              ),
            ),
          )
          .orderBy(desc(unifiedPosts.publishedAt), desc(unifiedPosts.id))
          .limit(query.limit);
        return toFeedPosts(query.userId, rows.map(toPost));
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
      create({ handles, ...contact }) {
        return claimingHandles(contact, handles, () =>
          db.transaction(async (tx) => {
            const [row] = await tx.insert(crmContacts).values(contact).returning();
            if (!row) throw new Error('Insert returned no contact');
            await insertHandles(tx, row, handles);
            return onlyContact(await withHandles([row], tx));
          }),
        );
      },

      update(userId, contactId, { handles, lastInteractionAt, ...fields }) {
        return claimingHandles({ userId, contactId }, handles ?? [], () =>
          db.transaction(async (tx) => {
            const [row] = await tx
              .update(crmContacts)
              .set({
                ...fields,
                ...(lastInteractionAt !== undefined && {
                  lastInteractionAt: lastInteractionAt === null ? null : new Date(lastInteractionAt),
                }),
                updatedAt: sql`now()`,
              })
              .where(isContact(userId, contactId))
              .returning();
            if (!row) return null;
            if (handles) {
              await tx.delete(crmContactHandles).where(eq(crmContactHandles.contactId, row.id));
              await insertHandles(tx, row, handles);
            }
            return onlyContact(await withHandles([row], tx));
          }),
        );
      },

      async delete(userId, contactId) {
        const deleted = await db
          .delete(crmContacts)
          .where(isContact(userId, contactId))
          .returning({ id: crmContacts.id });
        return deleted.length > 0;
      },

      async recordInteraction(userId, contactId, at) {
        const rows = await db
          .update(crmContacts)
          // `greatest` ignores nulls.
          .set({
            lastInteractionAt: sql`greatest(${crmContacts.lastInteractionAt}, ${at}::timestamptz)`,
          })
          .where(isContact(userId, contactId))
          .returning();
        const [contact] = await withHandles(rows);
        return contact ?? null;
      },

      find(userId, contactId) {
        return findContact(isContact(userId, contactId));
      },

      findByHandle,

      async list({ userId, search, tag, staleSince, after, limit }) {
        const term = search && containing(search);
        const handleTerm = search && containing(search.replace(/^@/, ''));
        const lastInteraction = sql`coalesce(${crmContacts.lastInteractionAt}, ${NEVER_INTERACTED}::timestamptz)`;
        const [position, order] = staleSince
          ? [
              beyond({ timestamp: lastInteraction, id: crmContacts.id }, after, 'asc'),
              [asc(lastInteraction), asc(crmContacts.id)],
            ]
          : [
              beyond({ timestamp: crmContacts.createdAt, id: crmContacts.id }, after, 'desc'),
              [desc(crmContacts.createdAt), desc(crmContacts.id)],
            ];
        const rows = await db
          .select()
          .from(crmContacts)
          .where(
            and(
              eq(crmContacts.userId, userId),
              term && handleTerm
                ? or(
                    ilike(crmContacts.displayName, term),
                    ilike(crmContacts.notes, term),
                    exists(
                      db
                        .select({ id: crmContactHandles.id })
                        .from(crmContactHandles)
                        .where(
                          and(
                            eq(crmContactHandles.contactId, crmContacts.id),
                            ilike(crmContactHandles.handle, handleTerm),
                          ),
                        ),
                    ),
                  )
                : undefined,
              tag ? hasTag(tag) : undefined,
              staleSince
                ? or(
                    isNull(crmContacts.lastInteractionAt),
                    lt(crmContacts.lastInteractionAt, new Date(staleSince)),
                  )
                : undefined,
              position,
            ),
          )
          .orderBy(...order)
          .limit(limit);
        return withHandles(rows);
      },

      async listTags(userId) {
        const rows = await db
          .selectDistinct({ tag: sql<string>`unnest(${crmContacts.tags})` })
          .from(crmContacts)
          .where(eq(crmContacts.userId, userId));
        return rows.map((row) => row.tag).sort();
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
              hasTag(WATCHLIST_TAG),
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
