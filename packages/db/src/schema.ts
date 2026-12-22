import {
  ACCOUNT_STATUSES,
  FEED_SOURCE_TYPES,
  MEDIA_TYPES,
  PLATFORMS,
  REPLY_CAPABILITIES,
  type AiBriefingHighlight,
} from '@social-crm/core';
import {
  bigint,
  boolean,
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const platformEnum = pgEnum('platform', PLATFORMS);
export const accountStatusEnum = pgEnum('account_status', ACCOUNT_STATUSES);
export const feedSourceTypeEnum = pgEnum('feed_source_type', FEED_SOURCE_TYPES);
export const mediaTypeEnum = pgEnum('media_type', MEDIA_TYPES);
export const replyCapabilityEnum = pgEnum('reply_capability', REPLY_CAPABILITIES);

/**
 * Millisecond precision matches the domain's timestamps. With Postgres's default
 * microseconds, a cursor would round down and pagination would skip rows.
 */
const instant = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const createdAt = () => instant('created_at').notNull().defaultNow();
const metric = (name: string) => bigint(name, { mode: 'number' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  createdAt: createdAt(),
});

export const connectedAccounts = pgTable(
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

export const crmContacts = pgTable(
  'crm_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    notes: text('notes').notNull().default(''),
    tags: text('tags').array().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // Target of the handles foreign key that keeps a handle's user equal to its contact's.
    unique('crm_contacts_id_user_unique').on(t.id, t.userId),
    index('crm_contacts_user_created_idx').on(t.userId, t.createdAt, t.id),
  ],
);

export const crmContactHandles = pgTable(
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

export const unifiedPosts = pgTable(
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
    index('unified_posts_account_feed_idx').on(
      t.connectedAccountId,
      t.publishedAt,
      t.id,
    ),
  ],
);

export const unifiedComments = pgTable(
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
    index('unified_comments_parent_idx').on(t.parentCommentId),
  ],
);

export const metricSnapshots = pgTable(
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

export const aiBriefings = pgTable(
  'ai_briefings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    periodStart: instant('period_start').notNull(),
    periodEnd: instant('period_end').notNull(),
    summary: text('summary').notNull(),
    highlights: jsonb('highlights').$type<AiBriefingHighlight[]>().notNull().default([]),
    model: text('model').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ai_briefings_user_created_idx').on(t.userId, t.createdAt)],
);
