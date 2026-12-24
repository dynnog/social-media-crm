import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  ConflictError,
  HandleTakenError,
  NOT_IN_PIPELINE,
  stableId,
  type ContactQuery,
  type CrmContactHandle,
  type NewContact,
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
const NONE = { added: 0, overLimit: 0 };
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
const add = (displayName: string, fields: Partial<NewContact> = {}) =>
  contacts.create({
    userId: USER,
    displayName,
    notes: '',
    tags: [],
    handles: [],
    ...NOT_IN_PIPELINE,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
    ...fields,
  });
const names = async (query: Partial<ContactQuery>) =>
  (await contacts.list({ userId: USER, limit: 50, after: null, ...query })).map(
    (contact) => contact.displayName,
  );

describe('changing contacts', () => {
  it('changes only the given fields', async () => {
    const contact = await add('Ana', { handles: [x('ana')], tags: ['vip'], notes: 'Old' });
    const updated = await contacts.update(USER, contact.id, () => ({ notes: 'New' }));
    expect(updated).toEqual({ ...contact, notes: 'New', updatedAt: updated?.updatedAt });
    expect(await contacts.find(USER, contact.id)).toEqual(updated);
  });

  it('replaces the handles, keeping, adding and removing', async () => {
    const contact = await add('Ana', { handles: [x('ana'), x('old')] });
    const handles: CrmContactHandle[] = [{ platform: 'threads', handle: 'ana' }, x('ana')];
    expect((await contacts.update(USER, contact.id, () => ({ handles })))?.handles).toEqual(handles);
    expect(await contacts.findByHandle(USER, x('old'))).toBeNull();
    expect((await contacts.update(USER, contact.id, () => ({ handles: [] })))?.handles).toEqual([]);
  });

  it('sets and clears the last interaction', async () => {
    const { id } = await add('Ana');
    const set = await contacts.update(USER, id, () => ({ lastInteractionAt: EARLY }));
    expect(set?.lastInteractionAt).toBe(EARLY);
    expect((await contacts.update(USER, id, () => ({ notes: 'x' })))?.lastInteractionAt).toBe(EARLY);
    const cleared = await contacts.update(USER, id, () => ({ lastInteractionAt: null }));
    expect(cleared?.lastInteractionAt).toBeNull();
  });

  it('never moves the last interaction back when recording one', async () => {
    const { id } = await add('Ana');
    expect((await contacts.recordInteraction(USER, id, LATE))?.lastInteractionAt).toBe(LATE);
    expect((await contacts.recordInteraction(USER, id, EARLY))?.lastInteractionAt).toBe(LATE);
  });

  it('decides on what is stored, and changes nothing if that fails', async () => {
    const contact = await add('Ana', { notes: 'Old', handles: [x('ana')] });
    await contacts.update(USER, contact.id, (current) => {
      expect(current).toEqual(contact);
      return { notes: `${current.notes} and new` };
    });
    const refused = contacts.update(USER, contact.id, () => {
      throw new RangeError('No');
    });
    await expect(refused).rejects.toThrow(RangeError);
    expect((await contacts.find(USER, contact.id))?.notes).toBe('Old and new');
  });

  it('clears the follow-up only when an interaction completes it', async () => {
    const plan = { nextFollowUpAt: LATE, nextFollowUpNote: 'Call' };
    const { id } = await add('Ana', plan);
    expect(await contacts.recordInteraction(USER, id, EARLY)).toMatchObject(plan);
    expect(
      await contacts.recordInteraction(USER, id, LATE, { completesFollowUp: true }),
    ).toMatchObject({ lastInteractionAt: LATE, nextFollowUpAt: null, nextFollowUpNote: null });
  });

  it('does nothing for a missing contact or one of another user', async () => {
    const { id } = await add('Ana');
    for (const [userId, contactId] of [
      [USER, MISSING],
      [SEED_USER_ID, id],
    ] as const) {
      expect(await contacts.update(userId, contactId, () => ({ notes: 'x' }))).toBeNull();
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
      contacts.update(USER, ben.id, () => ({ notes: 'New', handles: [x('ben'), x('ana')] })),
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

  it.each([
    ['photo', []],
    ['ben', ['Ben']],
    ['lens', ['Ana Lima', 'Cleo']],
  ])('leaves the notes out of a search for %j if asked to', async (search, expected) => {
    expect((await names({ search, searchNotes: false })).sort()).toEqual(expected);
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

describe('listing by pipeline and follow-up', () => {
  beforeEach(async () => {
    await add('Lead', { pipelineTrack: 'lead', pipelineStage: 'asked', nextFollowUpAt: LATE });
    await add('Brand', { pipelineTrack: 'brand', pipelineStage: 'pitched', nextFollowUpAt: EARLY });
    await add('Collab', { pipelineTrack: 'collab', pipelineStage: 'pitched', tags: ['vip'] });
    await add('Casual', { nextFollowUpAt: '2026-05-01T00:00:00.001Z' });
  });

  it('filters by track and stage', async () => {
    expect(await names({ pipelineTrack: 'brand' })).toEqual(['Brand']);
    expect((await names({ pipelineStage: 'pitched' })).sort()).toEqual(['Brand', 'Collab']);
    expect(await names({ pipelineTrack: 'collab', pipelineStage: 'pitched' })).toEqual(['Collab']);
    expect(await names({ pipelineTrack: 'lead', tag: 'vip' })).toEqual([]);
  });

  it('finds due follow-ups, earliest first, across pages', async () => {
    expect(await names({ followUpBy: LATE })).toEqual(['Brand', 'Lead']);
    // Takes precedence over the order of stale contacts.
    expect(await names({ followUpBy: LATE, staleSince: LATE })).toEqual(['Brand', 'Lead']);
    const [first] = await contacts.list({ userId: USER, limit: 1, after: null, followUpBy: LATE });
    expect(
      await names({ followUpBy: LATE, after: { timestamp: EARLY, id: first?.id ?? '' } }),
    ).toEqual(['Lead']);
    expect(await names({ followUpBy: '2026-01-01T00:00:00.000Z' })).toEqual([]);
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
        ? {
            id: studio,
            displayName: 'Northlight Studio',
            tags: ['brand', 'watchlist'],
            pipelineTrack: 'brand',
            pipelineStage: 'warming_up',
          }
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
      ...NOT_IN_PIPELINE,
      nextFollowUpAt: null,
      nextFollowUpNote: null,
    });
  } finally {
    await pglite.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

it.each(['0003_crm_pipelines', '0004_ai_briefings'])('only adds nullable columns and indexes in %s', (tag) => {
  const file = readFileSync(join(migrationsFolder, `${tag}.sql`), 'utf8');
  const statements = file.split('--> statement-breakpoint').map((statement) => statement.trim());
  expect(statements.length).toBeGreaterThan(0);
  for (const statement of statements) {
    expect(statement).toMatch(/^(ALTER TABLE "\w+" ADD COLUMN|CREATE (UNIQUE )?INDEX) /);
    expect(statement).not.toMatch(/NOT NULL|DEFAULT/);
  }
});

describe('LinkedIn handles', () => {
  it('only adds a value to the list of platforms', () => {
    const file = readFileSync(join(migrationsFolder, '0005_linkedin_crm_handle.sql'), 'utf8');
    expect(file.trim()).toBe(
      `ALTER TYPE "public"."platform" ADD VALUE IF NOT EXISTS 'linkedin';`,
    );
  });

  it('belong to one contact, like any other', async () => {
    const handle: CrmContactHandle = { platform: 'linkedin', handle: 'josé-garcía-1a2b' };
    const contact = await add('José', { handles: [handle, x('jose')] });
    expect(contact.handles).toEqual([x('jose'), handle]);
    expect((await contacts.findByHandle(USER, handle))?.id).toBe(contact.id);
    expect(await names({ search: 'garcía' })).toEqual(['José']);
    await expect(add('Other', { handles: [handle] })).rejects.toThrow(HandleTakenError);
    // The same name elsewhere is somebody else.
    await add('Namesake', { handles: [{ ...handle, platform: 'instagram' }] });
  });
});

describe('adding many contacts', () => {
  const person = (displayName: string, handles: CrmContactHandle[]): Omit<NewContact, 'userId'> => ({
    displayName,
    notes: '',
    tags: [],
    handles,
    ...NOT_IN_PIPELINE,
    nextFollowUpAt: null,
    nextFollowUpNote: null,
  });

  it('leaves out those with a handle in use, and changes nobody', async () => {
    const known = await add('Known', { handles: [x('known')], notes: 'Mine' });
    const list = [person('New', [x('new')]), person('Renamed', [x('known')]), person('No handle', [])];
    expect(await contacts.createMissing(USER, list)).toEqual({ added: 2, overLimit: 0 });
    expect((await names({})).sort()).toEqual(['Known', 'New', 'No handle']);
    expect(await contacts.find(USER, known.id)).toEqual(known);
    expect(await contacts.createMissing(USER, list.slice(0, 2))).toEqual(NONE);
    expect(await contacts.createMissing(USER, [])).toEqual(NONE);
  });

  it('does not mind who else tracks the same person', async () => {
    // The demo user has this one.
    expect(await contacts.createMissing(USER, [person('Maya', [x('mayamakes')])])).toMatchObject({ added: 1 });
  });

  it('asks the database only for the same handles of the same user and platform', async () => {
    const statements: { text: string; params: unknown[] }[] = [];
    const client = new PGlite();
    const db = drizzle(client, {
      schema,
      logger: { logQuery: (text, params) => statements.push({ text, params }) },
    });
    await migrate(db, { migrationsFolder });
    await seedDatabase(db);
    const repository = createRepositories(db).contacts;
    statements.length = 0;
    // The demo user has her on X, not on LinkedIn.
    const maya: CrmContactHandle = { platform: 'linkedin', handle: 'mayamakes' };
    const list = [
      person('Maya', [x('mayamakes')]),
      person('Namesake', [maya, x('namesake')]),
    ];
    expect(await repository.createMissing(SEED_USER_ID, list)).toMatchObject({ added: 1 });
    expect((await repository.findByHandle(SEED_USER_ID, maya))?.displayName).toBe('Namesake');
    const lookup = statements.find(({ text }) => text.startsWith('select'));
    expect(lookup?.text).toMatch(/"user_id" = .+"platform" = .+"handle" in/);
    expect(lookup?.params).toEqual(
      expect.arrayContaining([SEED_USER_ID, 'x', 'linkedin', 'mayamakes', 'namesake']),
    );
    await client.close();
  });

  it('handles as many as an import may have', async () => {
    const many = Array.from({ length: 2_000 }, (_, index) => person(`P${index}`, [x(`p${index}`)]));
    expect(await contacts.createMissing(USER, many)).toMatchObject({ added: 2_000 });
    expect(await contacts.createMissing(USER, many)).toEqual(NONE);
    expect(await contacts.count({ userId: USER })).toBe(2_000);
  });
});

describe('changing the tags of several contacts', () => {
  it('changes all of them or none', async () => {
    const [ana, bo] = [await add('Ana', { tags: ['vip'] }), await add('Bo')];
    const both = [ana.id, bo.id, ana.id];
    expect(await contacts.retag(USER, both, ({ tags }) => [...tags, 'new'])).toBeNull();
    expect((await contacts.find(USER, ana.id))?.tags).toEqual(['vip', 'new']);
    expect((await contacts.find(USER, bo.id))?.tags).toEqual(['new']);

    expect(await contacts.retag(USER, [ana.id, MISSING], () => [])).toBe(MISSING);
    // Another user's contacts are as good as missing.
    expect(await contacts.retag(SEED_USER_ID, [ana.id], () => [])).toBe(ana.id);
    const failing = contacts.retag(USER, both, ({ displayName }) => {
      if (displayName === 'Bo') throw new Error('no');
      return [];
    });
    await expect(failing).rejects.toThrow('no');
    expect((await contacts.find(USER, ana.id))?.tags).toEqual(['vip', 'new']);
    expect(await contacts.retag(USER, [], () => [])).toBeNull();
  });
});

it('filters the feed by when posts were published', async () => {
  const all = await repositories.posts.listFeed({ userId: SEED_USER_ID, after: null, limit: 100 });
  const middle = all[Math.floor(all.length / 2)]?.publishedAt ?? '';
  const filter = { userId: SEED_USER_ID, publishedSince: middle };
  const recent = await repositories.posts.listFeed({ ...filter, after: null, limit: 100 });
  expect(recent).toEqual(all.filter((post) => post.publishedAt >= middle));
  expect(recent.length).toBeLessThan(all.length);
  expect(await repositories.posts.countNeedingReply(filter)).toBe(
    recent.filter((post) => post.unansweredCount > 0).length,
  );
});
