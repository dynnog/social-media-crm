import {
  aiBriefingSchema,
  ConflictError,
  HandleTakenError,
  NEVER_INTERACTED,
  PIPELINE_TRACKS,
  stagesOf,
  UNKNOWN_HANDLE,
  WATCHLIST_TAG,
  type AccountOverview,
  type AiBriefing,
  type AppUser,
  type ConnectedAccount,
  type ContactFilter,
  type ContactLimits,
  type ContactSummary,
  type CrmContact,
  type CrmContactHandle,
  type CursorPosition,
  type FeedFilter,
  type FeedPost,
  type McpToken,
  type PlatformProfile,
  type Repositories,
  type StoredCredentials,
  type Subscription,
  type ThreadComment,
  type UnifiedComment,
  type UnifiedPost,
  type UsagePeriod,
} from '@social-crm/core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  ilike,
  arrayOverlaps,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import { alias, type PgColumn, type PgSelect, type PgTable } from 'drizzle-orm/pg-core';
import { tablesOf, type CrmDatabase } from './client.js';
import type { Tables } from './schema.js';

/** In an upsert, Postgres leaves `xmax` at 0 only for rows it inserted. */
const wasInserted = sql<boolean>`(xmax = 0)`;

type Transaction = Parameters<Parameters<CrmDatabase['transaction']>[0]>[0];
type Row<Name extends keyof Tables> = Tables[Name] extends PgTable
  ? InferSelectModel<Tables[Name]>
  : never;
type Authored = Pick<UnifiedPost, 'platform' | 'authorHandle'>;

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

function toAccount(row: Row<'connectedAccounts'>): ConnectedAccount {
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

function toPost(row: Row<'unifiedPosts'>): UnifiedPost {
  const { createdAt: _createdAt, lastTriagedAt: _lastTriagedAt, publishedAt, ...post } = row;
  return { ...post, publishedAt: publishedAt.toISOString() };
}

function toComment(row: {
  comment: Row<'unifiedComments'>;
  platform: UnifiedComment['platform'];
}): UnifiedComment {
  const { createdAt: _createdAt, publishedAt, ...comment } = row.comment;
  return { ...comment, platform: row.platform, publishedAt: publishedAt.toISOString() };
}

/** Parsed, because the columns are nullable and JSON columns can hold anything. */
const toBriefing = (row: Row<'aiBriefings'>): AiBriefing =>
  aiBriefingSchema.parse({ ...row, createdAt: row.createdAt.toISOString() });

/** Drizzle wraps driver errors, so look for Postgres's unique_violation down the cause chain. */
function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && current.code === '23505') return true;
  }
  return false;
}

/** Drizzle leaves out fields that are undefined, and clears those that are null. */
const toDate = (timestamp: string | null | undefined): Date | null | undefined =>
  typeof timestamp === 'string' ? new Date(timestamp) : timestamp;

/** For `ilike`, with the text's own wildcards taken literally. */
const containing = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

const toUsageKey = ({ userId, meter, period, accountId = '' }: UsagePeriod) => ({
  userId,
  meter,
  scope: accountId,
  period,
});
function toProfile(row: Row<'platformProfileCache'>): PlatformProfile {
  const { platform: _platform, fetchedAt, ...profile } = row;
  return { ...profile, fetchedAt: fetchedAt.toISOString() };
}

export function createRepositories(db: CrmDatabase): Repositories {
  const {
    aiBriefings,
    billingSubscriptions,
    connectedAccounts,
    crmContactHandles,
    crmContacts,
    mcpApiTokens,
    metricSnapshots,
    oauthStates,
    platformProfileCache,
    replyOutbox,
    stripeWebhookEvents,
    syncStates,
    unifiedComments,
    unifiedPosts,
    usageLedger,
    users,
  } = tablesOf(db);

  const hasTag = (tag: string): SQL => sql`${tag} = any(${crmContacts.tags})`;
  const isUsage = (usage: UsagePeriod) => {
    const { userId, meter, scope, period } = toUsageKey(usage);
    return and(
      eq(usageLedger.userId, userId),
      eq(usageLedger.meter, meter),
      eq(usageLedger.scope, scope),
      eq(usageLedger.period, period),
    );
  };

  const isAccount = (userId: string, accountId: string) =>
    and(eq(connectedAccounts.id, accountId), eq(connectedAccounts.userId, userId));

  /** For tables that only know the account, not whose it is. */
  const ownAccounts = (userId: string) =>
    db
      .select({ id: connectedAccounts.id })
      .from(connectedAccounts)
      .where(eq(connectedAccounts.userId, userId));

  /**
   * Guards what is written under somebody's accounts or posts. Services only get here with
   * things they looked up for this user, so if this throws, there is a bug.
   */
  async function assertOwn(
    userId: string,
    kind: 'accounts' | 'posts',
    ids: readonly string[],
  ): Promise<void> {
    const wanted = [...new Set(ids)];
    const owned =
      kind === 'accounts'
        ? await db.$count(
            connectedAccounts,
            and(eq(connectedAccounts.userId, userId), inArray(connectedAccounts.id, wanted)),
          )
        : await db.$count(
            unifiedPosts,
            and(
              inArray(unifiedPosts.id, wanted),
              inArray(unifiedPosts.connectedAccountId, ownAccounts(userId)),
            ),
          );
    if (owned !== wanted.length) throw new Error(`Some of these ${kind} are not of this user`);
  }

  /**
   * Lets nobody else who does this for the same user go on until the transaction ends. Adding
   * rows that refer to the user does not have to wait.
   */
  const lockUser = (tx: Pick<CrmDatabase, 'select'>, userId: string) =>
    tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');

  /** A transaction that is undone if it adds more contacts than `limits` allow. */
  function writingContacts<T>(
    userId: string,
    { total = null, watched = null }: ContactLimits,
    write: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    const isOfUser = eq(crmContacts.userId, userId);
    const limits = [
      ...(total ? [{ ...total, counted: isOfUser }] : []),
      ...(watched ? [{ ...watched, counted: and(isOfUser, hasTag(WATCHLIST_TAG)) }] : []),
    ];
    return db.transaction(async (tx) => {
      if (limits.length === 0) return write(tx);
      await lockUser(tx, userId);
      const before: number[] = [];
      for (const { counted } of limits) before.push(await tx.$count(crmContacts, counted));
      const result = await write(tx);
      for (const [index, { counted, max, exceeded }] of limits.entries()) {
        const after = await tx.$count(crmContacts, counted);
        if (after > (before[index] ?? 0) && after > max) throw exceeded();
      }
      return result;
    });
  }

  const selectComments = () =>
    db
      .select({ comment: getTableColumns(unifiedComments), platform: unifiedPosts.platform })
      .from(unifiedComments)
      .innerJoin(unifiedPosts, eq(unifiedPosts.id, unifiedComments.postId))
      .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
      .$dynamic();

  async function withHandles(
    rows: Row<'crmContacts'>[],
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
      nextFollowUpAt: row.nextFollowUpAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /** The contacts behind a page of posts or comments, by author, in one query. */
  async function findAuthors(
    userId: string,
    items: readonly Authored[],
  ): Promise<(item: Authored) => ContactSummary | null> {
    const handles = new Set(items.map((item) => item.authorHandle));
    // Not a handle, so it must not match a contact who happens to be called that.
    handles.delete(UNKNOWN_HANDLE);
    if (handles.size === 0) return () => null;
    const platforms = new Set(items.map((item) => item.platform));
    const keyOf = (platform: string, handle: string) => `${platform}:${handle}`;
    const rows = await db
      .select({
        platform: crmContactHandles.platform,
        handle: crmContactHandles.handle,
        contact: {
          id: crmContacts.id,
          displayName: crmContacts.displayName,
          tags: crmContacts.tags,
          pipelineTrack: crmContacts.pipelineTrack,
          pipelineStage: crmContacts.pipelineStage,
        },
      })
      .from(crmContactHandles)
      .innerJoin(crmContacts, eq(crmContacts.id, crmContactHandles.contactId))
      .where(
        and(
          eq(crmContactHandles.userId, userId),
          inArray(crmContactHandles.platform, [...platforms]),
          inArray(crmContactHandles.handle, [...handles]),
        ),
      );
    const byAuthor = new Map(rows.map((row) => [keyOf(row.platform, row.handle), row.contact]));
    return (item) => byAuthor.get(keyOf(item.platform, item.authorHandle)) ?? null;
  }

  const incoming = alias(unifiedComments, 'incoming');
  const answer = alias(unifiedComments, 'answer');
  /**
   * Whether the `incoming` comment on a post in `unified_posts` needs a reply. The rule
   * is described at `FeedPost.unansweredCount`.
   *
   * Handled comments are recognized by when they were stored here, not by when they were
   * written: sync can bring in a comment that is older than the user's last look.
   */
  const isUnanswered = and(
    eq(unifiedPosts.replyCapability, 'inline_api'),
    eq(incoming.isOwn, false),
    or(isNull(unifiedPosts.lastTriagedAt), gt(incoming.createdAt, unifiedPosts.lastTriagedAt)),
    notExists(
      db
        .select({ id: answer.id })
        .from(answer)
        .where(
          and(
            eq(answer.postId, incoming.postId),
            eq(answer.isOwn, true),
            or(
              eq(answer.parentCommentId, incoming.id),
              and(
                gte(answer.publishedAt, incoming.publishedAt),
                or(
                  isNull(answer.parentCommentId),
                  // Instagram puts every reply in a thread under its first comment.
                  eq(answer.parentCommentId, incoming.parentCommentId),
                ),
              ),
            ),
          ),
        ),
    ),
  );
  const needsReply = exists(
    db
      .select({ id: incoming.id })
      .from(incoming)
      .where(and(eq(incoming.postId, unifiedPosts.id), isUnanswered)),
  );

  async function countUnanswered(
    userId: string,
    postIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (postIds.length === 0) return new Map();
    const rows = await db
      .select({ postId: incoming.postId, total: count() })
      .from(incoming)
      .innerJoin(unifiedPosts, eq(unifiedPosts.id, incoming.postId))
      .where(
        and(
          inArray(incoming.postId, [...postIds]),
          inArray(unifiedPosts.connectedAccountId, ownAccounts(userId)),
          isUnanswered,
        ),
      )
      .groupBy(incoming.postId);
    return new Map(rows.map((row) => [row.postId, row.total]));
  }

  async function toFeedPosts(
    userId: string,
    rows: Row<'unifiedPosts'>[],
  ): Promise<FeedPost[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [contactOf, unanswered, counts, snapshots] = await Promise.all([
      findAuthors(userId, rows),
      countUnanswered(userId, ids),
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
    return rows.map((row) => ({
      ...toPost(row),
      commentCount: countByPost.get(row.id) ?? 0,
      metrics: metricsByPost.get(row.id) ?? null,
      contact: contactOf(row),
      unansweredCount: unanswered.get(row.id) ?? 0,
      lastTriagedAt: row.lastTriagedAt?.toISOString() ?? null,
    }));
  }

  const selectPost = (userId: string, postId: string) =>
    db
      .select(getTableColumns(unifiedPosts))
      .from(unifiedPosts)
      .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
      .where(and(eq(unifiedPosts.id, postId), eq(connectedAccounts.userId, userId)));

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

  /** For queries that join the posts' accounts. */
  const matchesFeed = (filter: FeedFilter) =>
    and(
      eq(connectedAccounts.userId, filter.userId),
      filter.platforms && inArray(unifiedPosts.platform, filter.platforms),
      filter.connectedAccountIds &&
        inArray(unifiedPosts.connectedAccountId, filter.connectedAccountIds),
      filter.feedSourceTypes && inArray(unifiedPosts.feedSourceType, filter.feedSourceTypes),
      filter.contactId ? isAuthor(filter.userId, filter.contactId) : undefined,
      filter.publishedSince
        ? gte(unifiedPosts.publishedAt, new Date(filter.publishedSince))
        : undefined,
    );

  const matchesContact = ({ userId, search, tag, anyTag, staleSince, ...filter }: ContactFilter) => {
    const platforms = filter.searchHandlesOn && [...filter.searchHandlesOn];
    const term = search && containing(search);
    const handleTerm = search && containing(search.replace(/^@/, ''));
    return and(
      eq(crmContacts.userId, userId),
      term && handleTerm
        ? or(
            ilike(crmContacts.displayName, term),
            filter.searchNotes === false ? undefined : ilike(crmContacts.notes, term),
            exists(
              db
                .select({ id: crmContactHandles.id })
                .from(crmContactHandles)
                .where(
                  and(
                    eq(crmContactHandles.contactId, crmContacts.id),
                    ilike(crmContactHandles.handle, handleTerm),
                    platforms && inArray(crmContactHandles.platform, platforms),
                  ),
                ),
            ),
          )
        : undefined,
      tag ? hasTag(tag) : undefined,
      anyTag && arrayOverlaps(crmContacts.tags, [...anyTag]),
      filter.pipelineTrack && eq(crmContacts.pipelineTrack, filter.pipelineTrack),
      filter.pipelineStage && eq(crmContacts.pipelineStage, filter.pipelineStage),
      filter.inPipeline ? isNotNull(crmContacts.pipelineTrack) : undefined,
      filter.followUpBy
        ? lte(crmContacts.nextFollowUpAt, new Date(filter.followUpBy))
        : undefined,
      staleSince
        ? or(
            isNull(crmContacts.lastInteractionAt),
            lt(crmContacts.lastInteractionAt, new Date(staleSince)),
          )
        : undefined,
    );
  };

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
    handles: () => readonly CrmContactHandle[],
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      for (const handle of handles()) {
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

  const toUser = (row: Row<'users'>): AppUser => ({
    id: row.id,
    authUserId: row.authUserId,
    trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
    customerId: row.stripeCustomerId,
    mcpMetaConsent:
      row.mcpMetaConsentGrantedAt && row.mcpMetaConsentVersion !== null
        ? {
            grantedAt: row.mcpMetaConsentGrantedAt.toISOString(),
            version: row.mcpMetaConsentVersion,
          }
        : null,
  });
  const findUser = async (where: SQL): Promise<AppUser | null> => {
    const [row] = await db.select().from(users).where(where);
    return row ? toUser(row) : null;
  };

  const toMcpToken = (row: Row<'mcpApiTokens'>): McpToken => ({
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  });

  return {
    users: {
      find: (userId) => findUser(eq(users.id, userId)),

      async provision(authUserId, trialEndsAt) {
        const isThem = eq(users.authUserId, authUserId);
        const known = await findUser(isThem);
        if (known) return known;
        await db
          .insert(users)
          .values({
            authUserId,
            email: `${authUserId}@ura.invalid`,
            displayName: 'Ura user',
            trialEndsAt: new Date(trialEndsAt),
          })
          // Another request of theirs was faster.
          .onConflictDoNothing();
        const added = await findUser(isThem);
        if (!added) throw new Error('The user was not saved');
        return added;
      },

      async setMcpMetaConsent(userId, consent) {
        await db
          .update(users)
          .set({
            mcpMetaConsentGrantedAt: consent && new Date(consent.grantedAt),
            mcpMetaConsentVersion: consent && consent.version,
          })
          .where(eq(users.id, userId));
      },
    },

    billing: {
      async listSubscriptions(userId) {
        const rows = await db
          .select()
          .from(billingSubscriptions)
          .where(eq(billingSubscriptions.userId, userId))
          .orderBy(desc(billingSubscriptions.createdAt), desc(billingSubscriptions.stripeSubscriptionId));
        return rows.map(
          (row): Subscription => ({
            id: row.stripeSubscriptionId,
            status: row.status,
            plan: row.plan,
            interval: row.interval,
            addOns: { x_pack: row.xPacks, extra_whatsapp: row.extraWhatsappNumbers },
            currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
            cancelsAt: row.cancelsAt?.toISOString() ?? null,
          }),
        );
      },

      async hasEvent(eventId) {
        return (await db.$count(stripeWebhookEvents, eq(stripeWebhookEvents.id, eventId))) > 0;
      },

      handleEvent(event, update) {
        return db.transaction(async (tx) => {
          // Waits for another transaction with the same event, and then finds it there.
          const [isNew] = await tx
            .insert(stripeWebhookEvents)
            .values(event)
            .onConflictDoNothing()
            .returning({ id: stripeWebhookEvents.id });
          if (!isNew) return false;
          if (!update) return true;
          const { userId, customerId, subscription } = update;
          const columns = {
            stripeCustomerId: customerId,
            status: subscription.status,
            plan: subscription.plan,
            interval: subscription.interval,
            xPacks: subscription.addOns.x_pack,
            extraWhatsappNumbers: subscription.addOns.extra_whatsapp,
            currentPeriodEnd: toDate(subscription.currentPeriodEnd),
            cancelsAt: toDate(subscription.cancelsAt),
            observedAt: new Date(update.observedAt),
          };
          await tx
            .insert(billingSubscriptions)
            .values({ stripeSubscriptionId: subscription.id, userId, ...columns })
            .onConflictDoUpdate({
              target: billingSubscriptions.stripeSubscriptionId,
              set: columns,
              setWhere: and(
                eq(billingSubscriptions.userId, userId),
                lte(billingSubscriptions.observedAt, columns.observedAt),
              ),
            });
          // The first one stays: the portal of one customer shows all of their subscriptions.
          await tx
            .update(users)
            .set({ stripeCustomerId: customerId })
            .where(and(eq(users.id, userId), isNull(users.stripeCustomerId)));
          return true;
        });
      },
    },

    mcpTokens: {
      create(token, max) {
        return db.transaction(async (tx) => {
          await lockUser(tx, token.userId);
          const working = await tx.$count(
            mcpApiTokens,
            and(eq(mcpApiTokens.userId, token.userId), isNull(mcpApiTokens.revokedAt)),
          );
          if (working >= max) return null;
          const [row] = await tx.insert(mcpApiTokens).values(token).returning();
          return row ? toMcpToken(row) : null;
        });
      },

      async list(userId) {
        const rows = await db
          .select()
          .from(mcpApiTokens)
          .where(eq(mcpApiTokens.userId, userId))
          .orderBy(desc(mcpApiTokens.createdAt), desc(mcpApiTokens.id));
        return rows.map(toMcpToken);
      },

      async revoke(userId, tokenId) {
        const revoked = await db
          .update(mcpApiTokens)
          .set({ revokedAt: sql`coalesce(${mcpApiTokens.revokedAt}, now())` })
          .where(and(eq(mcpApiTokens.id, tokenId), eq(mcpApiTokens.userId, userId)))
          .returning({ id: mcpApiTokens.id });
        return revoked.length > 0;
      },

      async findOwner(tokenHash) {
        const [row] = await db
          .select({ userId: mcpApiTokens.userId })
          .from(mcpApiTokens)
          .where(and(eq(mcpApiTokens.tokenHash, tokenHash), isNull(mcpApiTokens.revokedAt)));
        return row?.userId ?? null;
      },
    },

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

      listOldestFirst: (userId) =>
        db
          .select({ id: connectedAccounts.id, platform: connectedAccounts.platform })
          .from(connectedAccounts)
          .where(eq(connectedAccounts.userId, userId))
          .orderBy(asc(connectedAccounts.createdAt), asc(connectedAccounts.id)),

      async findCredentials(userId, accountId) {
        const [row] = await db
          .select()
          .from(connectedAccounts)
          .where(isAccount(userId, accountId));
        if (!row?.encryptedAccessToken) return null;
        return {
          encryptedAccessToken: row.encryptedAccessToken,
          encryptedRefreshToken: row.encryptedRefreshToken,
          tokenExpiresAt: row.tokenExpiresAt?.toISOString() ?? null,
        };
      },

      async saveCredentials(userId, accountId, credentials) {
        await db
          .update(connectedAccounts)
          .set(toCredentialColumns(credentials))
          .where(isAccount(userId, accountId));
      },

      async setStatus(userId, accountId, status) {
        await db
          .update(connectedAccounts)
          .set({ status })
          .where(isAccount(userId, accountId));
      },

      connect({ handle, displayName, ...account }, credentials, limits) {
        const columns = {
          handle,
          displayName,
          status: 'active' as const,
          ...toCredentialColumns(credentials),
        };
        const { userId, platform, platformAccountId } = account;
        return db.transaction(async (tx) => {
          if (limits) {
            await lockUser(tx, userId);
            const owned = await tx
              .select({
                platform: connectedAccounts.platform,
                platformAccountId: connectedAccounts.platformAccountId,
              })
              .from(connectedAccounts)
              .where(eq(connectedAccounts.userId, userId));
            const isNew = !owned.some(
              (row) => row.platform === platform && row.platformAccountId === platformAccountId,
            );
            const onX = owned.filter((row) => row.platform === 'x').length;
            const { connectedAccounts: max, xAccounts: maxOnX } = limits;
            const isFull =
              (max !== null && owned.length >= max) ||
              (platform === 'x' && maxOnX !== null && onX >= maxOnX);
            if (isNew && isFull) return false;
          }
          const saved = await tx
            .insert(connectedAccounts)
            .values({ ...account, ...columns })
            .onConflictDoUpdate({
              target: [connectedAccounts.platform, connectedAccounts.platformAccountId],
              set: columns,
              setWhere: eq(connectedAccounts.userId, userId),
            })
            .returning({ id: connectedAccounts.id });
          if (saved.length === 0) {
            throw new ConflictError('Another user has already connected this account');
          }
          return true;
        });
      },

      async find(userId, accountId) {
        const [row] = await db
          .select()
          .from(connectedAccounts)
          .where(isAccount(userId, accountId));
        return row ? toAccount(row) : null;
      },
    },

    posts: {
      async find(userId, postId) {
        const [row] = await selectPost(userId, postId);
        return row ? toPost(row) : null;
      },

      async findFeedPost(userId, postId) {
        const [post] = await toFeedPosts(userId, await selectPost(userId, postId));
        return post ?? null;
      },

      async listFeed(query) {
        const rows = await db
          .select(getTableColumns(unifiedPosts))
          .from(unifiedPosts)
          .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
          .where(
            and(
              matchesFeed(query),
              query.needsReply ? needsReply : undefined,
              beyond(
                { timestamp: unifiedPosts.publishedAt, id: unifiedPosts.id },
                query.after,
                'desc',
              ),
            ),
          )
          .orderBy(desc(unifiedPosts.publishedAt), desc(unifiedPosts.id))
          .limit(query.limit);
        return toFeedPosts(query.userId, rows);
      },

      async countNeedingReply(filter) {
        const [row] = await db
          .select({ total: count() })
          .from(unifiedPosts)
          .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
          .where(and(matchesFeed(filter), needsReply));
        return row?.total ?? 0;
      },

      countUnanswered,

      async listUnanswered(userId, limit, postId) {
        const from = <T extends PgSelect>(query: T) =>
          query
            .innerJoin(unifiedPosts, eq(unifiedPosts.id, incoming.postId))
            .innerJoin(connectedAccounts, eq(connectedAccounts.id, unifiedPosts.connectedAccountId))
            .where(
              and(
                eq(connectedAccounts.userId, userId),
                postId === undefined ? undefined : eq(incoming.postId, postId),
                isUnanswered,
              ),
            );
        const [[counted], rows] = await Promise.all([
          from(db.select({ total: count() }).from(incoming).$dynamic()),
          from(
            db
              .select({ comment: getTableColumns(incoming), post: getTableColumns(unifiedPosts) })
              .from(incoming)
              .$dynamic(),
          )
            .orderBy(desc(incoming.publishedAt), desc(incoming.id))
            .limit(limit),
        ]);
        const items = rows.map(({ comment, post }) => ({
          comment: toComment({ comment, platform: post.platform }),
          post: toPost(post),
        }));
        const contactOf = await findAuthors(
          userId,
          items.map(({ comment }) => comment),
        );
        return {
          total: counted?.total ?? 0,
          newest: items.map(({ comment, post }) => ({
            comment: { ...comment, contact: contactOf(comment) },
            post,
          })),
        };
      },

      async markTriaged(userId, postId) {
        const rows = await db
          .update(unifiedPosts)
          // The database's clock, like the comments' `created_at` that it is compared with.
          .set({ lastTriagedAt: sql`now()` })
          .from(connectedAccounts)
          .where(
            and(
              eq(unifiedPosts.id, postId),
              eq(connectedAccounts.id, unifiedPosts.connectedAccountId),
              eq(connectedAccounts.userId, userId),
            ),
          )
          .returning(getTableColumns(unifiedPosts));
        const [post] = await toFeedPosts(userId, rows);
        return post ?? null;
      },

      async saveMany(userId, posts) {
        if (posts.length === 0) return 0;
        await assertOwn(
          userId,
          'accounts',
          posts.map((post) => post.connectedAccountId),
        );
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

      async saveMetrics(userId, metrics) {
        if (metrics.length === 0) return;
        await assertOwn(
          userId,
          'accounts',
          metrics.map((metric) => metric.connectedAccountId),
        );
        await assertOwn(
          userId,
          'posts',
          metrics.flatMap(({ postId }) => (postId ? [postId] : [])),
        );
        await db
          .insert(metricSnapshots)
          .values(
            uniqueById(metrics).map((row) => ({ ...row, capturedAt: new Date(row.capturedAt) })),
          )
          .onConflictDoNothing();
      },

      async latestCommentCounts(userId, postIds) {
        if (postIds.length === 0) return new Map();
        const rows = await db
          .selectDistinctOn([metricSnapshots.postId], {
            postId: metricSnapshots.postId,
            comments: metricSnapshots.comments,
          })
          .from(metricSnapshots)
          .where(
            and(
              inArray(metricSnapshots.postId, [...postIds]),
              inArray(metricSnapshots.connectedAccountId, ownAccounts(userId)),
            ),
          )
          .orderBy(metricSnapshots.postId, desc(metricSnapshots.capturedAt));
        return new Map(
          rows.flatMap(({ postId, comments }) => (postId ? [[postId, comments] as const] : [])),
        );
      },

      async listOutdated({ userId, accountId, publishedSince, countedBefore, limit }) {
        const counted = db
          .select({ id: metricSnapshots.id })
          .from(metricSnapshots)
          .where(
            and(
              eq(metricSnapshots.postId, unifiedPosts.id),
              gte(metricSnapshots.capturedAt, new Date(countedBefore)),
              isNotNull(metricSnapshots.comments),
            ),
          );
        const rows = await db
          .select()
          .from(unifiedPosts)
          .where(
            and(
              eq(unifiedPosts.connectedAccountId, accountId),
              inArray(unifiedPosts.connectedAccountId, ownAccounts(userId)),
              eq(unifiedPosts.feedSourceType, 'owned'),
              gte(unifiedPosts.publishedAt, new Date(publishedSince)),
              notExists(counted),
            ),
          )
          .orderBy(desc(unifiedPosts.publishedAt), desc(unifiedPosts.id))
          .limit(limit);
        return rows.map(toPost);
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
        const comments = rows.map(toComment);
        const contactOf = await findAuthors(query.userId, comments);
        return comments.map(
          (comment): ThreadComment => ({ ...comment, contact: contactOf(comment) }),
        );
      },

      async saveMany(userId, comments) {
        if (comments.length === 0) return 0;
        await assertOwn(
          userId,
          'posts',
          comments.map((comment) => comment.postId),
        );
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
      create({ handles, nextFollowUpAt, ...contact }, limits = {}) {
        return claimingHandles(contact, () => handles, () =>
          writingContacts(contact.userId, limits, async (tx) => {
            const [row] = await tx
              .insert(crmContacts)
              .values({ ...contact, nextFollowUpAt: toDate(nextFollowUpAt) })
              .returning();
            if (!row) throw new Error('Insert returned no contact');
            await insertHandles(tx, row, handles);
            return onlyContact(await withHandles([row], tx));
          }),
        );
      },

      update(userId, contactId, decide, watchLimit = null) {
        let claimed: readonly CrmContactHandle[] = [];
        return claimingHandles({ userId, contactId }, () => claimed, () =>
          writingContacts(userId, { watched: watchLimit }, async (tx) => {
            const stored = await tx
              .select()
              .from(crmContacts)
              .where(isContact(userId, contactId))
              .for('update');
            if (stored.length === 0) return null;
            const { handles, lastInteractionAt, nextFollowUpAt, ...fields } = decide(
              onlyContact(await withHandles(stored, tx)),
            );
            claimed = handles ?? [];
            const [row] = await tx
              .update(crmContacts)
              .set({
                ...fields,
                lastInteractionAt: toDate(lastInteractionAt),
                nextFollowUpAt: toDate(nextFollowUpAt),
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

      createMissing(userId, contacts, limits = {}) {
        return writingContacts(userId, limits, async (tx) => {
          const keyOf = (item: CrmContactHandle) => `${item.platform}:${item.handle}`;
          const rows = contacts.map(({ handles, ...contact }) => ({
            contact: { ...contact, userId, id: crypto.randomUUID() },
            handles: handles.map((handle) => ({ ...handle, userId })),
          }));
          const wanted = rows.flatMap((row) => row.handles);
          // Namesakes on other platforms do not matter.
          const isWanted = [...new Set(wanted.map((item) => item.platform))].map((platform) => {
            const handles = wanted.filter((item) => item.platform === platform);
            return and(
              eq(crmContactHandles.platform, platform),
              inArray(crmContactHandles.handle, handles.map((item) => item.handle)),
            );
          });
          const stored =
            isWanted.length === 0
              ? []
              : await tx
                  .select()
                  .from(crmContactHandles)
                  .where(and(eq(crmContactHandles.userId, userId), or(...isWanted)));
          const taken = new Set(stored.map(keyOf));
          const unknown = rows.filter((row) => !row.handles.some((item) => taken.has(keyOf(item))));
          if (unknown.length === 0) return { added: 0, overLimit: 0 };
          let missing = unknown;
          if (limits.total) {
            const { max, exceeded } = limits.total;
            const room = max - (await tx.$count(crmContacts, eq(crmContacts.userId, userId)));
            if (room <= 0) throw exceeded();
            missing = unknown.slice(0, room);
          }
          const overLimit = unknown.length - missing.length;

          await tx.insert(crmContacts).values(
            missing.map(({ contact }) => ({
              ...contact,
              nextFollowUpAt: toDate(contact.nextFollowUpAt),
            })),
          );
          const handles = missing.flatMap((row) =>
            row.handles.map((handle) => ({ ...handle, contactId: row.contact.id })),
          );
          if (handles.length === 0) return { added: missing.length, overLimit };
          const saved = await tx
            .insert(crmContactHandles)
            .values(handles)
            .onConflictDoNothing()
            .returning({ contactId: crmContactHandles.contactId });
          // Somebody else was given a handle since it was looked up.
          const counts = Map.groupBy(saved, (row) => row.contactId);
          const beaten = missing.filter(
            (row) => (counts.get(row.contact.id)?.length ?? 0) < row.handles.length,
          );
          if (beaten.length > 0) {
            const ids = beaten.map((row) => row.contact.id);
            await tx.delete(crmContacts).where(inArray(crmContacts.id, ids));
          }
          return { added: missing.length - beaten.length, overLimit };
        });
      },

      async retag(userId, contactIds, decide, watchLimit = null) {
        const ids = [...new Set(contactIds)];
        if (ids.length === 0) return null;
        return writingContacts(userId, { watched: watchLimit }, async (tx) => {
          const stored = await tx
            .select({
              id: crmContacts.id,
              displayName: crmContacts.displayName,
              tags: crmContacts.tags,
            })
            .from(crmContacts)
            .where(and(eq(crmContacts.userId, userId), inArray(crmContacts.id, ids)))
            // Always in the same order, so that two of these cannot wait for each other.
            .orderBy(asc(crmContacts.id))
            .for('update');
          const found = new Set(stored.map((contact) => contact.id));
          const unknown = ids.find((id) => !found.has(id));
          if (unknown !== undefined) return unknown;
          for (const contact of stored) {
            const tags = decide(contact);
            if (tags.join('\n') === contact.tags.join('\n')) continue;
            await tx
              .update(crmContacts)
              .set({ tags, updatedAt: sql`now()` })
              .where(isContact(userId, contact.id));
          }
          return null;
        });
      },

      async delete(userId, contactId) {
        const deleted = await db
          .delete(crmContacts)
          .where(isContact(userId, contactId))
          .returning({ id: crmContacts.id });
        return deleted.length > 0;
      },

      async recordInteraction(userId, contactId, at, { completesFollowUp = false } = {}) {
        const rows = await db
          .update(crmContacts)
          .set({
            // `greatest` ignores nulls.
            lastInteractionAt: sql`greatest(${crmContacts.lastInteractionAt}, ${at}::timestamptz)`,
            ...(completesFollowUp && { nextFollowUpAt: null, nextFollowUpNote: null }),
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

      async list({ after, limit, ...filter }) {
        const lastInteraction = sql`coalesce(${crmContacts.lastInteractionAt}, ${NEVER_INTERACTED}::timestamptz)`;
        const longestWaiting = filter.followUpBy
          ? crmContacts.nextFollowUpAt
          : filter.staleSince && lastInteraction;
        const [position, order] = longestWaiting
          ? [
              beyond({ timestamp: longestWaiting, id: crmContacts.id }, after, 'asc'),
              [asc(longestWaiting), asc(crmContacts.id)],
            ]
          : [
              beyond({ timestamp: crmContacts.createdAt, id: crmContacts.id }, after, 'desc'),
              [desc(crmContacts.createdAt), desc(crmContacts.id)],
            ];
        const rows = await db
          .select()
          .from(crmContacts)
          .where(and(matchesContact(filter), position))
          .orderBy(...order)
          .limit(limit);
        return withHandles(rows);
      },

      count: (filter) => db.$count(crmContacts, matchesContact(filter)),

      async countByStage(userId) {
        const rows = await db
          .select({
            track: crmContacts.pipelineTrack,
            stage: crmContacts.pipelineStage,
            total: count(),
          })
          .from(crmContacts)
          .where(and(eq(crmContacts.userId, userId), isNotNull(crmContacts.pipelineTrack)))
          .groupBy(crmContacts.pipelineTrack, crmContacts.pipelineStage);
        return PIPELINE_TRACKS.flatMap((track) =>
          stagesOf(track).flatMap((stage) => {
            const row = rows.find((item) => item.track === track && item.stage === stage);
            return row ? [{ track, stage, count: row.total }] : [];
          }),
        );
      },

      async listTags(userId) {
        const rows = await db
          .selectDistinct({ tag: sql<string>`unnest(${crmContacts.tags})` })
          .from(crmContacts)
          .where(eq(crmContacts.userId, userId));
        return rows.map((row) => row.tag).sort();
      },

      async listWatchedHandles(userId, platform, maxContacts = null) {
        const first = db
          .select({ id: crmContacts.id })
          .from(crmContacts)
          .where(and(eq(crmContacts.userId, userId), hasTag(WATCHLIST_TAG)))
          .orderBy(asc(crmContacts.createdAt), asc(crmContacts.id))
          .limit(maxContacts ?? 0);
        const rows = await db
          .select({ handle: crmContactHandles.handle })
          .from(crmContactHandles)
          .innerJoin(crmContacts, eq(crmContacts.id, crmContactHandles.contactId))
          .where(
            and(
              eq(crmContactHandles.userId, userId),
              eq(crmContactHandles.platform, platform),
              hasTag(WATCHLIST_TAG),
              maxContacts === null ? undefined : inArray(crmContacts.id, first),
            ),
          )
          .orderBy(asc(crmContactHandles.handle));
        return rows.map((row) => row.handle);
      },
    },

    briefings: {
      async save(briefing) {
        const at = new Date(briefing.createdAt);
        const [row] = await db
          .insert(aiBriefings)
          .values({
            ...briefing,
            summary: briefing.content.summary,
            periodStart: at,
            periodEnd: at,
            createdAt: at,
          })
          .onConflictDoNothing()
          .returning();
        return row ? toBriefing(row) : null;
      },

      async hasScheduled(userId, briefingDate) {
        const found = await db.$count(
          aiBriefings,
          and(
            eq(aiBriefings.userId, userId),
            eq(aiBriefings.briefingDate, briefingDate),
            eq(aiBriefings.kind, 'scheduled_morning'),
          ),
        );
        return found > 0;
      },

      async list({ userId, after, limit }) {
        const rows = await db
          .select()
          .from(aiBriefings)
          .where(
            and(
              eq(aiBriefings.userId, userId),
              isNotNull(aiBriefings.content),
              beyond({ timestamp: aiBriefings.createdAt, id: aiBriefings.id }, after, 'desc'),
            ),
          )
          .orderBy(desc(aiBriefings.createdAt), desc(aiBriefings.id))
          .limit(limit);
        return rows.map(toBriefing);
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

      async markSent(userId, id, reply) {
        await db
          .update(replyOutbox)
          .set({
            status: 'sent_upstream',
            reply,
            platformCommentId: reply.platformCommentId,
            updatedAt: sql`now()`,
          })
          .where(and(eq(replyOutbox.id, id), eq(replyOutbox.userId, userId)));
      },

      async markCompleted(userId, id) {
        await db
          .update(replyOutbox)
          .set({ status: 'completed', updatedAt: sql`now()` })
          .where(and(eq(replyOutbox.id, id), eq(replyOutbox.userId, userId)));
      },

      async markFailed(userId, id, errorCode) {
        await db
          .update(replyOutbox)
          .set({ status: 'failed', errorCode, updatedAt: sql`now()` })
          .where(and(eq(replyOutbox.id, id), eq(replyOutbox.userId, userId)));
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
      async reserve(usage, { size = 1, wanted, minimum, cap }) {
        await db.insert(usageLedger).values(toUsageKey(usage)).onConflictDoNothing();
        return db.transaction(async (tx) => {
          // Locked, so that two reservations cannot both see the same remainder.
          const [row] = await tx
            .select({ used: usageLedger.used })
            .from(usageLedger)
            .where(isUsage(usage))
            .for('update');
          const granted = Math.min(wanted, Math.floor((cap - (row?.used ?? 0)) / size));
          if (granted < minimum || granted <= 0) return null;
          await tx
            .update(usageLedger)
            .set({ used: sql`${usageLedger.used} + ${granted * size}` })
            .where(isUsage(usage));
          return granted;
        });
      },

      async release(usage, amount) {
        if (amount <= 0) return;
        await db
          .update(usageLedger)
          .set({ used: sql`greatest(${usageLedger.used} - ${amount}, 0)` })
          .where(isUsage(usage));
      },

      async get(usage) {
        const [row] = await db
          .select({ used: usageLedger.used })
          .from(usageLedger)
          .where(isUsage(usage));
        return row?.used ?? 0;
      },
    },

    profiles: {
      async findByHandle(platform, handle) {
        const [row] = await db
          .select()
          .from(platformProfileCache)
          .where(
            and(eq(platformProfileCache.platform, platform), eq(platformProfileCache.handle, handle)),
          );
        return row ? toProfile(row) : null;
      },

      async findByIds(platform, platformUserIds) {
        if (platformUserIds.length === 0) return [];
        const rows = await db
          .select()
          .from(platformProfileCache)
          .where(
            and(
              eq(platformProfileCache.platform, platform),
              inArray(platformProfileCache.platformUserId, [...platformUserIds]),
            ),
          );
        return rows.map(toProfile);
      },

      async save(platform, profiles) {
        // Neither a user nor a handle may be in there twice. The last one counts.
        const byHandle = new Map(profiles.map((profile) => [profile.handle, profile]));
        const unique = [
          ...new Map([...byHandle.values()].map((profile) => [profile.platformUserId, profile])).values(),
        ];
        if (unique.length === 0) return;
        await db.transaction(async (tx) => {
          // Handles change hands, so a row can be in the way because of either.
          await tx.delete(platformProfileCache).where(
            and(
              eq(platformProfileCache.platform, platform),
              or(
                inArray(platformProfileCache.platformUserId, unique.map((profile) => profile.platformUserId)),
                inArray(platformProfileCache.handle, unique.map((profile) => profile.handle)),
              ),
            ),
          );
          await tx
            .insert(platformProfileCache)
            .values(
              unique.map((profile) => ({
                ...profile,
                platform,
                fetchedAt: new Date(profile.fetchedAt),
              })),
            )
            // Someone else saved the same profile meanwhile, which is just as good.
            .onConflictDoNothing();
        });
      },
    },

    syncStates: {
      async find(userId, accountId) {
        const [row] = await db
          .select({ newestPostIds: syncStates.newestPostIds })
          .from(syncStates)
          .where(
            and(
              eq(syncStates.connectedAccountId, accountId),
              inArray(syncStates.connectedAccountId, ownAccounts(userId)),
            ),
          );
        return row ?? null;
      },

      async save(userId, accountId, { at, ...state }) {
        await assertOwn(userId, 'accounts', [accountId]);
        const columns = { ...state, lastSyncedAt: new Date(at) };
        await db
          .insert(syncStates)
          .values({ connectedAccountId: accountId, ...columns })
          .onConflictDoUpdate({ target: syncStates.connectedAccountId, set: columns });
      },
    },
  };
}
