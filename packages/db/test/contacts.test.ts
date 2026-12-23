import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  ConflictError,
  HandleTakenError,
  stableId,
  type ContactQuery,
  type CrmContactHandle,
  type Repositories,
} from '@social-crm/core';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  countRows,
  createRepositories,
  migrationsFolder,
  openLocalDatabase,
  schema,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '../src/index.js';

const USER = stableId('user', 'contacts-test');
const MISSING = stableId('contact', 'missing');
const EARLY = '2026-03-01T00:00:00.000Z';
const LATE = '2026-05-01T00:00:00.000Z';

let connection: DatabaseConnection;
let contacts: Repositories['contacts'];
let repositories: Repositories;

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
  await connection.db
    .insert(schema.users)
    .values({ id: USER, email: 'contacts@example.com', displayName: 'Contacts' });
  repositories = createRepositories(connection.db);
  contacts = repositories.contacts;
});
afterAll(() => connection.close());
beforeEach(() => connection.db.delete(schema.crmContacts).where(eq(schema.crmContacts.userId, USER)));

const x = (handle: string): CrmContactHandle => ({ platform: 'x', handle });
const add = (displayName: string, fields: { handles?: CrmContactHandle[]; tags?: string[]; notes?: string } = {}) =>
  contacts.create({ userId: USER, displayName, notes: '', tags: [], handles: [], ...fields });
const names = async (query: Partial<ContactQuery>) =>
  (await contacts.list({ userId: USER, limit: 50, after: null, ...query })).map(
    (contact) => contact.displayName,
  );

describe('changing contacts', () => {
  it('changes only the given fields', async () => {
    const contact = await add('Ana', { handles: [x('ana')], tags: ['vip'], notes: 'Old' });
    const updated = await contacts.update(USER, contact.id, { notes: 'New' });
    expect(updated).toEqual({ ...contact, notes: 'New', updatedAt: updated?.updatedAt });
    expect(await contacts.find(USER, contact.id)).toEqual(updated);
  });

  it('replaces the handles, keeping, adding and removing', async () => {
    const contact = await add('Ana', { handles: [x('ana'), x('old')] });
    const handles: CrmContactHandle[] = [{ platform: 'threads', handle: 'ana' }, x('ana')];
    expect((await contacts.update(USER, contact.id, { handles }))?.handles).toEqual(handles);
    expect(await contacts.findByHandle(USER, x('old'))).toBeNull();
    expect((await contacts.update(USER, contact.id, { handles: [] }))?.handles).toEqual([]);
  });

  it('sets and clears the last interaction', async () => {
    const { id } = await add('Ana');
    const set = await contacts.update(USER, id, { lastInteractionAt: EARLY });
    expect(set?.lastInteractionAt).toBe(EARLY);
    expect((await contacts.update(USER, id, { notes: 'x' }))?.lastInteractionAt).toBe(EARLY);
    const cleared = await contacts.update(USER, id, { lastInteractionAt: null });
    expect(cleared?.lastInteractionAt).toBeNull();
  });

  it('never moves the last interaction back when recording one', async () => {
    const { id } = await add('Ana');
    expect((await contacts.recordInteraction(USER, id, LATE))?.lastInteractionAt).toBe(LATE);
    expect((await contacts.recordInteraction(USER, id, EARLY))?.lastInteractionAt).toBe(LATE);
  });

  it('does nothing for a missing contact or one of another user', async () => {
    const { id } = await add('Ana');
    for (const [userId, contactId] of [
      [USER, MISSING],
      [SEED_USER_ID, id],
    ] as const) {
      expect(await contacts.update(userId, contactId, { notes: 'x' })).toBeNull();
      expect(await contacts.recordInteraction(userId, contactId, LATE)).toBeNull();
      expect(await contacts.delete(userId, contactId)).toBe(false);
    }
    expect(await contacts.find(USER, id)).toMatchObject({ notes: '', lastInteractionAt: null });
  });
});

describe('a handle that belongs to another contact', () => {
  it('is refused with its owner, leaving both contacts as they were', async () => {
    const ana = await add('Ana', { handles: [x('ana')] });
    const ben = await add('Ben', { handles: [x('ben')], notes: 'Old' });

    const create = add('Copy', { handles: [x('new'), x('ana')] });
    await expect(create).rejects.toBeInstanceOf(HandleTakenError);
    await expect(create).rejects.toBeInstanceOf(ConflictError);
    await expect(create).rejects.toMatchObject({
      handle: x('ana'),
      contact: { id: ana.id },
      message: '@ana on X is already linked to Ana',
    });
    await expect(
      contacts.update(USER, ben.id, { notes: 'New', handles: [x('ben'), x('ana')] }),
    ).rejects.toMatchObject({ handle: x('ana'), contact: { id: ana.id } });

    expect(await names({})).toEqual(expect.arrayContaining(['Ana', 'Ben']));
    expect(await names({})).toHaveLength(2);
    expect(await contacts.find(USER, ana.id)).toEqual(ana);
    expect(await contacts.find(USER, ben.id)).toEqual(ben);
  });

  it('is allowed on another platform and for another user', async () => {
    await add('Ana', { handles: [x('mayamakes')] });
    await expect(
      add('Ana on Threads', { handles: [{ platform: 'threads', handle: 'mayamakes' }] }),
    ).resolves.toBeDefined();
  });
});

it('deletes a contact with its handles but keeps posts and comments', async () => {
  const contactId = stableId('contact', SEED_USER_ID, 'maya');
  const query = { userId: SEED_USER_ID, limit: 100, after: null };
  expect(await repositories.posts.listFeed({ ...query, contactId })).not.toEqual([]);
  const before = await countRows(connection.db);

  expect(await contacts.delete(SEED_USER_ID, contactId)).toBe(true);

  expect(await countRows(connection.db)).toEqual({
    ...before,
    crm_contacts: (before['crm_contacts'] ?? 0) - 1,
    crm_contact_handles: (before['crm_contact_handles'] ?? 0) - 3,
  });
  expect(await contacts.find(SEED_USER_ID, contactId)).toBeNull();
  // The API seeds on every start, which must not bring the contact back.
  await seedDatabase(connection.db);
  expect(await contacts.find(SEED_USER_ID, contactId)).toBeNull();
});

describe('listing contacts', () => {
  beforeEach(async () => {
    await add('Ana Lima', { handles: [x('lens_club')], tags: ['vip', 'brand'] });
    await add('Ben', { notes: 'Met at 100% Photo', tags: ['vip'] });
    await add('Cleo', { handles: [x('lensxclub')], tags: ['watchlist'] });
  });

  it.each([
    ['LIMA', ['Ana Lima']],
    ['photo', ['Ben']],
    ['@LENSX', ['Cleo']],
    ['lens', ['Ana Lima', 'Cleo']],
    // Wildcards of SQL are ordinary characters here.
    ['s_c', ['Ana Lima']],
    ['100%', ['Ben']],
    ['%', ['Ben']],
    ['\\', []],
    ['nobody', []],
  ])('searches names, notes and handles for %j', async (search, expected) => {
    expect((await names({ search })).sort()).toEqual(expected);
  });

  it('filters by tag, and together with a search', async () => {
    expect((await names({ tag: 'vip' })).sort()).toEqual(['Ana Lima', 'Ben']);
    expect(await names({ tag: 'vip', search: 'ana' })).toEqual(['Ana Lima']);
    expect(await names({ tag: 'vi' })).toEqual([]);
    expect(await contacts.listTags(USER)).toEqual(['brand', 'vip', 'watchlist']);
  });

  it('finds stale contacts, the longest neglected first, across pages', async () => {
    const byName = async (name: string) => {
      const [contact] = await contacts.list({ userId: USER, limit: 1, after: null, search: name });
      if (!contact) throw new Error(`No ${name}`);
      return contact;
    };
    await contacts.recordInteraction(USER, (await byName('Ana')).id, LATE);
    await contacts.recordInteraction(USER, (await byName('Ben')).id, EARLY);

    expect(await names({ staleSince: '2026-06-01T00:00:00.000Z' })).toEqual([
      'Cleo',
      'Ben',
      'Ana Lima',
    ]);
    expect(await names({ staleSince: LATE })).toEqual(['Cleo', 'Ben']);
    const ben = await byName('Ben');
    expect(
      await names({
        staleSince: '2026-06-01T00:00:00.000Z',
        after: { timestamp: EARLY, id: ben.id },
      }),
    ).toEqual(['Ana Lima']);
  });
});

it('names the contact behind each author, and filters posts by contact', async () => {
  const query = { userId: SEED_USER_ID, limit: 100, after: null };
  const feed = await repositories.posts.listFeed(query);
  const studio = stableId('contact', SEED_USER_ID, 'northlight');
  const posts = await repositories.posts.listFeed({ ...query, contactId: studio });
  const expected = feed.filter(
    (post) => post.platform === 'instagram' && post.authorHandle === 'northlight.studio',
  );
  expect(expected.length).toBeGreaterThan(0);
  expect(posts).toEqual(expected);
  for (const post of feed) {
    expect(post.contact).toEqual(
      expected.some(({ id }) => id === post.id)
        ? { id: studio, displayName: 'Northlight Studio', tags: ['brand', 'watchlist'] }
        : null,
    );
  }
  expect(await repositories.posts.listFeed({ ...query, contactId: studio, userId: USER })).toEqual([]);
});

it('upgrades a Task 3 database without losing anything', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'social-crm-migrations-'));
  const pglite = new PGlite();
  try {
    cpSync(migrationsFolder, folder, { recursive: true });
    const journalFile = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const older = journal.entries.slice(0, 2);
    expect(older.at(-1)?.tag).toBe('0001_live_adapters');
    writeFileSync(journalFile, JSON.stringify({ ...journal, entries: older }));

    const db = drizzle(pglite, { schema });
    await migrate(db, { migrationsFolder: folder });
    await db.execute(sql`insert into users (id, email, display_name) values (${USER}, 'a@b.c', 'A')`);
    await db.execute(
      sql`insert into crm_contacts (id, user_id, display_name, tags) values (${MISSING}, ${USER}, 'Kept', '{vip}')`,
    );
    await db.execute(
      sql`insert into crm_contact_handles (contact_id, user_id, platform, handle) values (${MISSING}, ${USER}, 'x', 'kept')`,
    );

    await migrate(db, { migrationsFolder });
    expect(await createRepositories(db).contacts.find(USER, MISSING)).toMatchObject({
      displayName: 'Kept',
      tags: ['vip'],
      handles: [x('kept')],
      lastInteractionAt: null,
    });
  } finally {
    await pglite.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
