import {
  ACCOUNT_STATUSES,
  FEED_SOURCE_TYPES,
  MEDIA_TYPES,
  OAUTH_PROVIDERS,
  PLATFORMS,
  REPLY_CAPABILITIES,
  REPLY_STATUSES,
  SYNC_STATUSES,
  type AiProviderName,
  type BriefingContent,
  type BriefingContext,
  type BillingInterval,
  type BriefingKind,
  type PaidPlan,
  type PipelineStage,
  type PipelineTrack,
  type SubscriptionStatus,
  type SyncState,
  type UnifiedComment,
  type UsageMeter,
} from '@social-crm/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
  type PgTableFn,
} from 'drizzle-orm/pg-core';

/**
 * Millisecond precision matches the domain's timestamps. With Postgres's default
 * microseconds, a cursor would round down and pagination would skip rows.
 */
const instant = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const createdAt = () => instant('created_at').notNull().defaultNow();
const metric = (name: string) => bigint(name, { mode: 'number' });

const enumIn = (schema: PgSchema): typeof pgEnum => schema.enum.bind(schema);

/** Where the tables of PGlite are, which has nobody else's tables in it. */
export const LOCAL_SCHEMA = 'public';

/**
 * Every table and type, in one Postgres schema. All queries name that schema, so none can reach
 * a table of the same name that belongs to another app in the same database.
 */
export function defineTables(schemaName: string) {
  const isLocal = schemaName === LOCAL_SCHEMA;
  const table: PgTableFn<string | undefined> = isLocal ? pgTable : pgSchema(schemaName).table;
  const enumType: typeof pgEnum = isLocal ? pgEnum : enumIn(pgSchema(schemaName));

  const platformEnum = enumType('platform', PLATFORMS);
  const accountStatusEnum = enumType('account_status', ACCOUNT_STATUSES);
  const feedSourceTypeEnum = enumType('feed_source_type', FEED_SOURCE_TYPES);
  const mediaTypeEnum = enumType('media_type', MEDIA_TYPES);
  const replyCapabilityEnum = enumType('reply_capability', REPLY_CAPABILITIES);
  const replyStatusEnum = enumType('reply_status', REPLY_STATUSES);
  const oauthProviderEnum = enumType('oauth_provider', OAUTH_PROVIDERS);
  const syncStatusEnum = enumType('sync_status', SYNC_STATUSES);

  const users = table('users', {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * Not the address of the Ura account, for which this only has a placeholder: that one can
     * change, and then belong to somebody else. It is in every access token.
     */
    email: text('email').notNull().unique(),
    displayName: text('display_name').notNull(),
    /**
     * The user's id in Supabase Auth. Null for the one user of a personal installation. Not a
     * foreign key, because that would add triggers to a table that other apps share.
     */
    authUserId: uuid('auth_user_id').unique(),
    trialEndsAt: instant('trial_ends_at'),
    stripeCustomerId: text('stripe_customer_id').unique(),
    mcpMetaConsentGrantedAt: instant('mcp_meta_consent_granted_at'),
    mcpMetaConsentVersion: text('mcp_meta_consent_version'),
    createdAt: createdAt(),
  });

  const connectedAccounts = table(
    'connected_accounts',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      platform: platformEnum('platform').notNull(),
      platformAccountId: text('platform_account_id').notNull(),
      handle: text('handle').notNull(),
      displayName: text('display_name').notNull(),
      status: accountStatusEnum('status').notNull().default('active'),
      /** Ciphertext only. Encryption must be in place before anything writes these. */
      encryptedAccessToken: text('encrypted_access_token'),
      encryptedRefreshToken: text('encrypted_refresh_token'),
      tokenExpiresAt: instant('token_expires_at'),
      createdAt: createdAt(),
    },
    (t) => [
      unique('connected_accounts_platform_account_unique').on(t.platform, t.platformAccountId),
      // Target of the posts foreign key that keeps a post's platform equal to its account's.
      unique('connected_accounts_id_platform_unique').on(t.id, t.platform),
      index('connected_accounts_user_platform_idx').on(t.userId, t.platform),
    ],
  );

  const crmContacts = table(
    'crm_contacts',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      displayName: text('display_name').notNull(),
      notes: text('notes').notNull().default(''),
      tags: text('tags').array().notNull().default([]),
      /** Null if never. */
      lastInteractionAt: instant('last_interaction_at'),
      /** Text, not enums, so that adding a stage needs no migration. Services validate them. */
      pipelineTrack: text('pipeline_track').$type<PipelineTrack>(),
      pipelineStage: text('pipeline_stage').$type<PipelineStage>(),
      nextFollowUpAt: instant('next_follow_up_at'),
      nextFollowUpNote: text('next_follow_up_note'),
      createdAt: createdAt(),
      updatedAt: instant('updated_at').notNull().defaultNow(),
    },
    (t) => [
      // Target of the handles foreign key that keeps a handle's user equal to its contact's.
      unique('crm_contacts_id_user_unique').on(t.id, t.userId),
      index('crm_contacts_user_created_idx').on(t.userId, t.createdAt, t.id),
      index('crm_contacts_pipeline_idx').on(t.userId, t.pipelineTrack, t.createdAt, t.id),
      index('crm_contacts_follow_up_idx').on(t.userId, t.nextFollowUpAt, t.id),
    ],
  );

  const crmContactHandles = table(
    'crm_contact_handles',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      contactId: uuid('contact_id').notNull(),
      userId: uuid('user_id').notNull(),
      platform: platformEnum('platform').notNull(),
      /** Lowercase, without a leading `@`. */
      handle: text('handle').notNull(),
    },
    (t) => [
      foreignKey({
        name: 'crm_contact_handles_contact_fk',
        columns: [t.contactId, t.userId],
        foreignColumns: [crmContacts.id, crmContacts.userId],
      }).onDelete('cascade'),
      // One contact per handle for each user; different users may track the same person.
      unique('crm_contact_handles_user_handle_unique').on(t.userId, t.platform, t.handle),
      index('crm_contact_handles_contact_idx').on(t.contactId),
    ],
  );

  const unifiedPosts = table(
    'unified_posts',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      connectedAccountId: uuid('connected_account_id').notNull(),
      platform: platformEnum('platform').notNull(),
      platformPostId: text('platform_post_id').notNull(),
      feedSourceType: feedSourceTypeEnum('feed_source_type').notNull(),
      replyCapability: replyCapabilityEnum('reply_capability').notNull(),
      externalUrl: text('external_url').notNull(),
      mediaType: mediaTypeEnum('media_type').notNull(),
      mediaUrls: text('media_urls').array().notNull().default([]),
      title: text('title'),
      body: text('body').notNull(),
      authorHandle: text('author_handle').notNull(),
      authorDisplayName: text('author_display_name').notNull(),
      publishedAt: instant('published_at').notNull(),
      /** Comments stored up to then were marked as handled. */
      lastTriagedAt: instant('last_triaged_at'),
      createdAt: createdAt(),
    },
    (t) => [
      foreignKey({
        name: 'unified_posts_account_fk',
        columns: [t.connectedAccountId, t.platform],
        foreignColumns: [connectedAccounts.id, connectedAccounts.platform],
      }).onDelete('cascade'),
      // Per account, because two accounts can watch the same public post.
      unique('unified_posts_account_post_unique').on(t.connectedAccountId, t.platformPostId),
      index('unified_posts_feed_idx').on(t.publishedAt, t.id),
      // Finds the posts of a contact's handles.
      index('unified_posts_author_idx').on(t.platform, t.authorHandle, t.publishedAt, t.id),
      index('unified_posts_account_feed_idx').on(
        t.connectedAccountId,
        t.publishedAt,
        t.id,
      ),
    ],
  );

  const unifiedComments = table(
    'unified_comments',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      postId: uuid('post_id')
        .notNull()
        .references(() => unifiedPosts.id, { onDelete: 'cascade' }),
      parentCommentId: uuid('parent_comment_id'),
      platformCommentId: text('platform_comment_id').notNull(),
      body: text('body').notNull(),
      authorHandle: text('author_handle').notNull(),
      authorDisplayName: text('author_display_name').notNull(),
      isOwn: boolean('is_own').notNull().default(false),
      publishedAt: instant('published_at').notNull(),
      createdAt: createdAt(),
    },
    (t) => [
      unique('unified_comments_id_post_unique').on(t.id, t.postId),
      // Includes the post, so a comment cannot be nested under one from another post.
      foreignKey({
        name: 'unified_comments_parent_fk',
        columns: [t.parentCommentId, t.postId],
        foreignColumns: [t.id, t.postId],
      }).onDelete('cascade'),
      unique('unified_comments_post_comment_unique').on(t.postId, t.platformCommentId),
      index('unified_comments_thread_idx').on(t.postId, t.publishedAt, t.id),
      // Finds the user's replies while looking for unanswered comments.
      index('unified_comments_own_idx').on(t.postId).where(sql`${t.isOwn}`),
      index('unified_comments_parent_idx').on(t.parentCommentId),
    ],
  );

  const metricSnapshots = table(
    'metric_snapshots',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      connectedAccountId: uuid('connected_account_id')
        .notNull()
        .references(() => connectedAccounts.id, { onDelete: 'cascade' }),
      /** Null for account-level snapshots. */
      postId: uuid('post_id').references(() => unifiedPosts.id, { onDelete: 'cascade' }),
      capturedAt: instant('captured_at').notNull(),
      likes: metric('likes'),
      comments: metric('comments'),
      shares: metric('shares'),
      views: metric('views'),
      followers: metric('followers'),
    },
    (t) => [
      unique('metric_snapshots_capture_unique')
        .on(t.connectedAccountId, t.postId, t.capturedAt)
        .nullsNotDistinct(),
      index('metric_snapshots_post_idx').on(t.postId, t.capturedAt),
    ],
  );

  const aiBriefings = table(
    'ai_briefings',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /**
       * Not used since `context` holds what a briefing covers. Both are the time it was
       * written, because they cannot be null.
       */
      periodStart: instant('period_start').notNull(),
      periodEnd: instant('period_end').notNull(),
      /** Repeats the summary in `content`, for reading the table by hand. */
      summary: text('summary').notNull(),
      /** Not used. `content` replaced it. */
      highlights: jsonb('highlights').notNull().default([]),
      model: text('model').notNull(),
      // Added later, so nullable in the database. Every row written since has them.
      kind: text('kind').$type<BriefingKind>(),
      briefingDate: date('briefing_date', { mode: 'string' }),
      provider: text('provider').$type<AiProviderName>(),
      content: jsonb('content').$type<BriefingContent>(),
      context: jsonb('context').$type<BriefingContext>(),
      createdAt: createdAt(),
    },
    (t) => [
      index('ai_briefings_user_created_idx').on(t.userId, t.createdAt),
      // One morning briefing a day, whatever restarts or runs twice.
      uniqueIndex('ai_briefings_scheduled_unique')
        .on(t.userId, t.briefingDate)
        .where(sql`${t.kind} = 'scheduled_morning'`),
    ],
  );

  /** One row per intended reply, so that a retry can never publish it twice. */
  const replyOutbox = table(
    'reply_outbox',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      idempotencyKey: text('idempotency_key').notNull(),
      connectedAccountId: uuid('connected_account_id')
        .notNull()
        .references(() => connectedAccounts.id, { onDelete: 'cascade' }),
      postId: uuid('post_id')
        .notNull()
        .references(() => unifiedPosts.id, { onDelete: 'cascade' }),
      /** Not a foreign key: deleting the comment must not erase that a reply was sent. */
      parentCommentId: uuid('parent_comment_id'),
      body: text('body').notNull(),
      status: replyStatusEnum('status').notNull().default('pending'),
      platformCommentId: text('platform_comment_id'),
      /** The published reply, kept until and after it is stored as a comment. */
      reply: jsonb('reply').$type<UnifiedComment>(),
      errorCode: text('error_code'),
      createdAt: createdAt(),
      updatedAt: instant('updated_at').notNull().defaultNow(),
    },
    (t) => [unique('reply_outbox_user_key_unique').on(t.userId, t.idempotencyKey)],
  );

  /** Logins in progress. Rows are deleted when used. */
  const oauthStates = table('oauth_states', {
    stateHash: text('state_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: oauthProviderEnum('provider').notNull(),
    encryptedCodeVerifier: text('encrypted_code_verifier').notNull(),
    expiresAt: instant('expires_at').notNull(),
    createdAt: createdAt(),
  });

  /** Not used. `usage_ledger` replaced it. */
  const apiUsageLedger = table(
    'api_usage_ledger',
    {
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      platform: platformEnum('platform').notNull(),
      usageDate: date('usage_date', { mode: 'string' }).notNull(),
      reads: integer('reads').notNull().default(0),
    },
    (t) => [primaryKey({ columns: [t.userId, t.platform, t.usageDate] })],
  );

  /** How much of each limit is used up. `UsageMeter` says what there is and how it is counted. */
  const usageLedger = table(
    'usage_ledger',
    {
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** Text, not an enum, so that adding a limit needs no migration. */
      meter: text('meter').$type<UsageMeter>().notNull(),
      /**
       * A connected account, or empty. Not a foreign key: removing an account and connecting
       * it again must not start its month over.
       */
      scope: text('scope').notNull().default(''),
      period: text('period').notNull(),
      used: bigint('used', { mode: 'number' }).notNull().default(0),
    },
    (t) => [primaryKey({ columns: [t.userId, t.meter, t.scope, t.period] })],
  );

  /** Public profiles that a platform charged for, so that nobody pays for them again. */
  const platformProfileCache = table(
    'platform_profile_cache',
    {
      platform: platformEnum('platform').notNull(),
      platformUserId: text('platform_user_id').notNull(),
      /** Lowercase, without a leading `@`. */
      handle: text('handle').notNull(),
      displayName: text('display_name').notNull(),
      avatarUrl: text('avatar_url'),
      fetchedAt: instant('fetched_at').notNull(),
    },
    (t) => [
      uniqueIndex('platform_profile_cache_user_unique').on(t.platform, t.platformUserId),
      uniqueIndex('platform_profile_cache_handle_unique').on(t.platform, t.handle),
    ],
  );

  const syncStates = table('sync_states', {
    connectedAccountId: uuid('connected_account_id')
      .primaryKey()
      .references(() => connectedAccounts.id, { onDelete: 'cascade' }),
    lastSyncedAt: instant('last_synced_at').notNull(),
    status: syncStatusEnum('status').notNull(),
    errorCode: text('error_code'),
    newestPostIds: jsonb('newest_post_ids')
      .$type<SyncState['newestPostIds']>()
      .notNull()
      .default({}),
  });

  /** One row for each subscription at Stripe. A user can have several, such as an add-on. */
  const billingSubscriptions = table(
    'billing_subscriptions',
    {
      stripeSubscriptionId: text('stripe_subscription_id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      stripeCustomerId: text('stripe_customer_id').notNull(),
      /** Text, not enums, so that adding one needs no migration. */
      status: text('status').$type<SubscriptionStatus>().notNull(),
      plan: text('plan').$type<PaidPlan>(),
      interval: text('interval').$type<BillingInterval>().notNull(),
      xPacks: integer('x_packs').notNull().default(0),
      extraWhatsappNumbers: integer('extra_whatsapp_numbers').notNull().default(0),
      currentPeriodEnd: instant('current_period_end'),
      cancelsAt: instant('cancels_at'),
      /** When Stripe was asked for this. An older answer never replaces it. */
      observedAt: instant('observed_at').notNull(),
      createdAt: createdAt(),
    },
    (t) => [index('billing_subscriptions_user_idx').on(t.userId, t.createdAt)],
  );

  /** What Stripe has told us already, because it can say things twice. Without what it said. */
  const stripeWebhookEvents = table('stripe_webhook_events', {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    processedAt: instant('processed_at').notNull().defaultNow(),
  });

  const mcpApiTokens = table(
    'mcp_api_tokens',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      label: text('label').notNull(),
      /** The first characters of the token, to tell it from others. Too few to guess the rest. */
      prefix: text('prefix').notNull(),
      /** SHA-256. The token itself is not stored anywhere. */
      tokenHash: text('token_hash').notNull().unique(),
      createdAt: createdAt(),
      /** Always null so far: only the MCP server would know, and it must not be able to write. */
      lastUsedAt: instant('last_used_at'),
      revokedAt: instant('revoked_at'),
    },
    (t) => [index('mcp_api_tokens_user_idx').on(t.userId, t.createdAt)],
  );

  const tables = {
    users,
    connectedAccounts,
    crmContacts,
    crmContactHandles,
    unifiedPosts,
    unifiedComments,
    metricSnapshots,
    aiBriefings,
    replyOutbox,
    oauthStates,
    apiUsageLedger,
    usageLedger,
    platformProfileCache,
    syncStates,
    billingSubscriptions,
    stripeWebhookEvents,
    mcpApiTokens,
  };
  // Without any policy, this shuts out everyone but the owner of the tables, which is how the
  // API connects. So Supabase's own API stays closed, even if somebody exposes this schema.
  for (const item of Object.values(tables)) item.enableRLS();

  return {
    ...tables,
    platformEnum,
    accountStatusEnum,
    feedSourceTypeEnum,
    mediaTypeEnum,
    replyCapabilityEnum,
    replyStatusEnum,
    oauthProviderEnum,
    syncStatusEnum,
  };
}
export type Tables = ReturnType<typeof defineTables>;

/** Those of PGlite, also for Drizzle Kit, which writes the migrations from them. */
export const {
  platformEnum,
  accountStatusEnum,
  feedSourceTypeEnum,
  mediaTypeEnum,
  replyCapabilityEnum,
  replyStatusEnum,
  oauthProviderEnum,
  syncStatusEnum,
  users,
  connectedAccounts,
  crmContacts,
  crmContactHandles,
  unifiedPosts,
  unifiedComments,
  metricSnapshots,
  aiBriefings,
  replyOutbox,
  oauthStates,
  apiUsageLedger,
  usageLedger,
  platformProfileCache,
  syncStates,
  billingSubscriptions,
  stripeWebhookEvents,
  mcpApiTokens,
} = defineTables(LOCAL_SCHEMA);
