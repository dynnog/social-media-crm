import { pathToFileURL } from 'node:url';
import {
  createAdapterRegistry,
  FEED_SOURCE_TYPES,
  MOCK_NOW,
  MockMetaAdapter,
  MockXAdapter,
  stableId,
  type ConnectedAccount,
  type CrmContactHandle,
  type FollowUp,
  type MetricSnapshot,
  type Page,
  type PipelinePosition,
  type Platform,
  type UnifiedComment,
  type UnifiedPost,
} from '@social-crm/core';
import { sql } from 'drizzle-orm';
import { createDatabase, tablesOf, type CrmDatabase } from './client.js';

export const SEED_USER_ID = stableId('user', 'demo');

const account = (
  platform: Platform,
  platformAccountId: string,
  handle: string,
  displayName: string,
): ConnectedAccount => ({
  id: stableId('account', platform, platformAccountId),
  userId: SEED_USER_ID,
  platform,
  platformAccountId,
  handle,
  displayName,
  status: 'active',
  tokenExpiresAt: null,
});

export const SEED_ACCOUNTS = {
  instagramMain: account('instagram', 'ig_1001', 'demo.creates', 'Demo Creates'),
  instagramStudio: account('instagram', 'ig_1002', 'demo.studio', 'Demo Studio'),
  facebookPage: account('facebook', 'fb_2001', 'democreates', 'Demo Creates'),
  threads: account('threads', 'th_3001', 'demo.creates', 'Demo Creates'),
  xMain: account('x', 'x_4001', 'democreates', 'Demo Creates'),
  xBuilds: account('x', 'x_4002', 'demobuilds', 'Demo Builds'),
} as const satisfies Record<string, ConnectedAccount>;

const SEED_CONTACTS: readonly {
  key: string;
  displayName: string;
  notes: string;
  tags: string[];
  handles: CrmContactHandle[];
  plan: PipelinePosition & FollowUp;
}[] = [
  {
    key: 'maya',
    displayName: 'Maya Okafor',
    notes: 'Comments on most posts. Open to a collaboration in spring.',
    tags: ['collaborator', 'superfan'],
    handles: [
      { platform: 'instagram', handle: 'maya.makes' },
      { platform: 'threads', handle: 'maya.makes' },
      { platform: 'x', handle: 'mayamakes' },
    ],
    plan: {
      pipelineTrack: 'collab',
      pipelineStage: 'building_rapport',
      nextFollowUpAt: MOCK_NOW,
      nextFollowUpNote: 'Suggest a date for the joint shoot.',
    },
  },
  {
    key: 'northlight',
    displayName: 'Northlight Studio',
    notes: 'Potential sponsor.',
    tags: ['brand', 'watchlist'],
    handles: [{ platform: 'instagram', handle: 'northlight.studio' }],
    plan: {
      pipelineTrack: 'brand',
      pipelineStage: 'warming_up',
      nextFollowUpAt: null,
      nextFollowUpNote: null,
    },
  },
];

async function collect<T>(fetchPage: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await fetchPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

/** The one user of an installation without logins. Returns whether it is new. */
export async function ensureLocalUser(db: CrmDatabase): Promise<boolean> {
  const { users } = tablesOf(db);
  const added = await db
    .insert(users)
    .values({ id: SEED_USER_ID, email: 'demo@example.com', displayName: 'Demo Creator' })
    .onConflictDoNothing()
    .returning({ id: users.id });
  return added.length > 0;
}

async function addDemoContacts(db: CrmDatabase): Promise<void> {
  const { crmContactHandles, crmContacts } = tablesOf(db);
  const seededAt = new Date(MOCK_NOW);
  await db.insert(crmContacts).values(
    SEED_CONTACTS.map(({ key, displayName, notes, tags, plan }) => ({
      id: stableId('contact', SEED_USER_ID, key),
      userId: SEED_USER_ID,
      displayName,
      notes,
      tags,
      ...plan,
      nextFollowUpAt: plan.nextFollowUpAt === null ? null : new Date(plan.nextFollowUpAt),
      createdAt: seededAt,
      updatedAt: seededAt,
    })),
  );
  await db.insert(crmContactHandles).values(
    SEED_CONTACTS.flatMap(({ key, handles }) =>
      handles.map(({ platform, handle }) => ({
        id: stableId('contact_handle', SEED_USER_ID, platform, handle),
        contactId: stableId('contact', SEED_USER_ID, key),
        userId: SEED_USER_ID,
        platform,
        handle,
      })),
    ),
  );
}

/**
 * Fills the database with demo data from the mock adapters. Ids are derived from
 * natural keys, so running it again adds nothing and keeps the user's own edits. Only
 * the platform's reply rules are refreshed on existing posts. Contacts are added once,
 * together with the user, so that deleted ones stay deleted.
 */
export async function seedDatabase(db: CrmDatabase): Promise<void> {
  const { connectedAccounts, metricSnapshots, unifiedComments, unifiedPosts } = tablesOf(db);
  const adapters = createAdapterRegistry([new MockMetaAdapter(), new MockXAdapter()]);
  const accounts = Object.values(SEED_ACCOUNTS);
  const posts: UnifiedPost[] = [];
  const comments: UnifiedComment[] = [];
  const metrics: MetricSnapshot[] = [];

  for (const source of accounts) {
    const adapter = adapters.get(source.platform);
    for (const sourceType of FEED_SOURCE_TYPES) {
      const fetched = await collect(async (cursor) => {
        const page = await adapter.fetchPosts(source, { sourceType, cursor, limit: 100 });
        metrics.push(...page.metrics);
        return page;
      });
      for (const post of fetched) {
        posts.push(post);
        comments.push(
          ...(await collect((cursor) =>
            adapter.fetchComments(source, post, { cursor, limit: 100 }),
          )),
        );
      }
    }
  }

  await db.transaction(async (tx) => {
    if (await ensureLocalUser(tx)) await addDemoContacts(tx);
    await tx
      .insert(connectedAccounts)
      .values(accounts.map((row) => ({ ...row, tokenExpiresAt: null })))
      .onConflictDoNothing();
    await tx
      .insert(unifiedPosts)
      .values(posts.map((post) => ({ ...post, publishedAt: new Date(post.publishedAt) })))
      .onConflictDoUpdate({
        target: [unifiedPosts.connectedAccountId, unifiedPosts.platformPostId],
        set: { replyCapability: sql`excluded.reply_capability` },
      });
    await tx
      .insert(unifiedComments)
      .values(
        comments.map(({ platform: _platform, ...comment }) => ({
          ...comment,
          publishedAt: new Date(comment.publishedAt),
        })),
      )
      .onConflictDoNothing();
    await tx
      .insert(metricSnapshots)
      .values(metrics.map((row) => ({ ...row, capturedAt: new Date(row.capturedAt) })))
      .onConflictDoNothing();
  });
}

export async function countRows(db: CrmDatabase): Promise<Record<string, number>> {
  const tables = tablesOf(db);
  return {
    users: await db.$count(tables.users),
    connected_accounts: await db.$count(tables.connectedAccounts),
    crm_contacts: await db.$count(tables.crmContacts),
    crm_contact_handles: await db.$count(tables.crmContactHandles),
    unified_posts: await db.$count(tables.unifiedPosts),
    unified_comments: await db.$count(tables.unifiedComments),
    metric_snapshots: await db.$count(tables.metricSnapshots),
  };
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Refusing to write demo data with NODE_ENV=production.');
  }
  if (process.env['AUTH_MODE'] === 'supabase') {
    throw new Error('Refusing to write demo data where people sign in (AUTH_MODE=supabase).');
  }
  const { db, close } = createDatabase(url, {
    maxConnections: 1,
    ...(process.env['DB_SCHEMA'] && { schemaName: process.env['DB_SCHEMA'] }),
  });
  try {
    await seedDatabase(db);
    console.table(await countRows(db));
  } finally {
    await close();
  }
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) await main();
