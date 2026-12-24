import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { replyCapabilityFor, stableId } from '@social-crm/core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  countRows,
  createDatabase,
  createRepositories,
  migrationsFolder,
  openLocalDatabase,
  schema,
  SEED_ACCOUNTS,
  SEED_USER_ID,
  seedDatabase,
} from '../src/index.js';

/** The constraint Postgres reports, which Drizzle keeps on the error's cause. */
async function violatedConstraint(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    return cause instanceof Error && 'constraint' in cause ? cause.constraint : error;
  }
  return 'no error';
}

it('has a committed migration for every schema change', async () => {
  const readJson = (file: string): unknown =>
    JSON.parse(readFileSync(`${migrationsFolder}/meta/${file}`, 'utf8'));
  const journal = readJson('_journal.json') as { entries: { idx: number }[] };
  const latest = String(journal.entries.at(-1)?.idx).padStart(4, '0');
  const committed = readJson(`${latest}_snapshot.json`) as ReturnType<typeof generateDrizzleJson>;

  expect(await generateMigration(committed, generateDrizzleJson(schema, committed.id))).toEqual([]);
  // Guards against the comparison above passing because it saw no tables.
  expect(await generateMigration(generateDrizzleJson({}), committed)).not.toEqual([]);
});

// PGlite is real Postgres compiled to WASM, so these run without Docker.
describe('migrated and seeded database', () => {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder });
    await seedDatabase(db);
  });
  afterAll(() => pglite.close());

  it('creates every table', async () => {
    const { rows } = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      'ai_briefings',
      'api_usage_ledger',
      'connected_accounts',
      'crm_contact_handles',
      'crm_contacts',
      'metric_snapshots',
      'oauth_states',
      'platform_profile_cache',
      'reply_outbox',
      'sync_states',
      'unified_comments',
      'unified_posts',
      'usage_ledger',
      'users',
    ]);
  });

  it('seeds several accounts per platform, every feed source and nested comments', async () => {
    const accounts = await db.select().from(schema.connectedAccounts);
    expect(accounts.filter((a) => a.platform === 'instagram')).toHaveLength(2);
    expect(accounts.filter((a) => a.platform === 'x')).toHaveLength(2);
    expect(accounts.every((a) => a.encryptedAccessToken === null)).toBe(true);

    const posts = await db.select().from(schema.unifiedPosts);
    for (const account of accounts) {
      const sources = posts.filter((p) => p.connectedAccountId === account.id);
      expect(new Set(sources.map((p) => p.feedSourceType)).size).toBe(3);
    }
    const comments = await db.select().from(schema.unifiedComments);
    expect(comments.some((c) => c.parentCommentId !== null)).toBe(true);
  });

  it('marks watchlist posts link-only on every platform, repairing older rows', async () => {
    await db
      .update(schema.unifiedPosts)
      .set({ replyCapability: 'inline_api' })
      .where(eq(schema.unifiedPosts.platform, 'x'));
    await seedDatabase(db);
    for (const post of await db.select().from(schema.unifiedPosts)) {
      expect(post.replyCapability).toBe(replyCapabilityFor(post.feedSourceType));
    }
  });

  it('is idempotent and keeps edits made since the last seed', async () => {
    const contactId = stableId('contact', SEED_USER_ID, 'maya');
    await db
      .update(schema.crmContacts)
      .set({ notes: 'Edited by the user' })
      .where(eq(schema.crmContacts.id, contactId));
    const before = await countRows(db);
    expect(Object.values(before).every((count) => count > 0)).toBe(true);

    await seedDatabase(db);
    await seedDatabase(db);

    expect(await countRows(db)).toEqual(before);
    const contact = await createRepositories(db).contacts.find(SEED_USER_ID, contactId);
    expect(contact?.notes).toBe('Edited by the user');
  });

  it('rejects connecting the same platform account twice', async () => {
    const { platform, platformAccountId, handle, displayName } = SEED_ACCOUNTS.xMain;
    const insert = db
      .insert(schema.connectedAccounts)
      .values({ userId: SEED_USER_ID, platform, platformAccountId, handle, displayName });
    expect(await violatedConstraint(insert)).toBe('connected_accounts_platform_account_unique');
  });

  it("rejects a post whose platform differs from its account's", async () => {
    const insert = db.insert(schema.unifiedPosts).values({
      connectedAccountId: SEED_ACCOUNTS.xMain.id,
      platform: 'instagram',
      platformPostId: 'wrong',
      feedSourceType: 'owned',
      replyCapability: 'inline_api',
      externalUrl: 'https://example.com',
      mediaType: 'text',
      body: '',
      authorHandle: 'a',
      authorDisplayName: 'A',
      publishedAt: new Date(),
    });
    expect(await violatedConstraint(insert)).toBe('unified_posts_account_fk');
  });

  it('rejects nesting a comment under one from another post', async () => {
    const [parent] = await db.select().from(schema.unifiedComments).limit(1);
    const posts = await db.select().from(schema.unifiedPosts);
    const otherPost = posts.find((post) => post.id !== parent?.postId);
    if (!parent || !otherPost) throw new Error('Seed is missing comments or posts');
    const insert = db.insert(schema.unifiedComments).values({
      postId: otherPost.id,
      parentCommentId: parent.id,
      platformCommentId: 'wrong',
      body: 'x',
      authorHandle: 'a',
      authorDisplayName: 'A',
      publishedAt: new Date(),
    });
    expect(await violatedConstraint(insert)).toBe('unified_comments_parent_fk');
  });
});

it('keeps local data between restarts', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'social-crm-'));
  const dataDir = join(parent, 'nested', 'pglite');
  try {
    const first = await openLocalDatabase(dataDir);
    await seedDatabase(first.db);
    await first.db.insert(schema.users).values({ email: 'kept@example.com', displayName: 'Kept' });
    const before = await countRows(first.db);
    await first.close();

    const second = await openLocalDatabase(dataDir);
    await seedDatabase(second.db);
    expect(await countRows(second.db)).toEqual(before);
    await second.close();
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

it('works through the production postgres-js client', async () => {
  const pglite = new PGlite();
  await migrate(drizzle(pglite), { migrationsFolder });
  const server = new PGLiteSocketServer({ db: pglite, host: '127.0.0.1', port: 0 });
  await server.start();
  const { db, close } = createDatabase(`postgres://postgres@${server.getServerConn()}/postgres`, {
    maxConnections: 1,
  });
  try {
    await seedDatabase(db);
    const repositories = createRepositories(db);
    const query = { userId: SEED_USER_ID, limit: 2 };
    const first = await repositories.posts.listFeed({ ...query, after: null });
    const last = first.at(-1);
    if (!last) throw new Error('Seed produced no posts');
    const second = await repositories.posts.listFeed({
      ...query,
      after: { timestamp: last.publishedAt, id: last.id },
    });
    expect(second).toHaveLength(2);
    expect(second.some((post) => first.some((seen) => seen.id === post.id))).toBe(false);
  } finally {
    await close();
    await server.stop();
    await pglite.close();
  }
});
