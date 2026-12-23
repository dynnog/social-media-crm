import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockDataDir } from '../src/data-dir-lock.js';
import {
  countRows,
  DatabaseInUseError,
  DatabaseNotReadyError,
  openLocalDatabase,
  openReadOnlyDatabase,
  schema,
  seedDatabase,
} from '../src/index.js';
import { connectPglite } from '../src/local.js';

// These still work, but a test can step in between two of their calls.
vi.mock('node:fs', { spy: true });
vi.mock('@electric-sql/pglite', { spy: true });

let parent: string;
let dataDir: string;
let lockFile: string;
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), 'social-crm-'));
  dataDir = join(parent, 'pglite');
  lockFile = `${dataDir}.lock`;
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

const openReadOnly = () => openReadOnlyDatabase({ kind: 'pglite', dataDir });

describe('one process at a time', () => {
  it('refuses to open a directory twice, until it is closed', async () => {
    const first = await openLocalDatabase(dataDir);
    expect(JSON.parse(readFileSync(lockFile, 'utf8'))).toEqual({
      pid: process.pid,
      startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as string,
    });
    await expect(openLocalDatabase(dataDir)).rejects.toThrow(DatabaseInUseError);
    await expect(openReadOnly()).rejects.toThrow(DatabaseInUseError);
    await first.close();
    expect(existsSync(lockFile)).toBe(false);
    await (await openLocalDatabase(dataDir)).close();
  });

  it('respects another running process, but not one that is gone', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    await once(other, 'spawn');
    writeFileSync(lockFile, String(other.pid));
    await expect(openLocalDatabase(dataDir)).rejects.toThrow(/stop `pnpm dev` or the MCP server/);
    expect(readFileSync(lockFile, 'utf8')).toBe(String(other.pid));

    other.kill('SIGKILL');
    await once(other, 'exit');
    await (await openLocalDatabase(dataDir)).close();
  });

  it('does not mistake its own number for a lock from before a restart', async () => {
    writeFileSync(lockFile, String(process.pid));
    await (await openLocalDatabase(dataDir)).close();
  });

  it.each(['', '{"pid":', '{}', 'null', '-1', '{"pid":"1"}'])(
    'plays safe if the lock file is damaged: %j',
    (content) => {
      writeFileSync(lockFile, content);
      expect(() => lockDataDir(dataDir)).toThrow(DatabaseInUseError);
      expect(readFileSync(lockFile, 'utf8')).toBe(content);
    },
  );

  it('uses one lock for a directory, however it is written', () => {
    const unlock = lockDataDir(`${dataDir}/`);
    expect(readdirSync(parent)).toEqual(['pglite.lock']);
    for (const same of [dataDir, `${dataDir}/`, join(parent, 'x', '..', 'pglite')]) {
      expect(() => lockDataDir(same)).toThrow(DatabaseInUseError);
    }
    unlock();
    lockDataDir(dataDir)();
    expect(readdirSync(parent)).toEqual([]);
  });

  it.each(['constructor', 'preparation'])('lets go at once if the %s of PGlite fails', async (part) => {
    if (part === 'constructor') {
      vi.mocked(PGlite).mockImplementationOnce(function () {
        throw new Error('broken');
      });
      await expect(openLocalDatabase(dataDir)).rejects.toThrow('broken');
    } else {
      const broken = connectPglite(dataDir, () => Promise.reject(new Error('broken')));
      await expect(broken).rejects.toThrow('broken');
    }
    expect(existsSync(lockFile)).toBe(false);
    await (await openLocalDatabase(dataDir)).close();
  });
});

describe('a lock that was left behind', () => {
  /** No process has this id: they are far smaller, and on Windows multiples of four. */
  const GONE = 2 ** 31 - 1;
  const own = expect.objectContaining({ pid: process.pid }) as unknown;
  const readLock = (): unknown => JSON.parse(readFileSync(lockFile, 'utf8'));

  /** Lets `change` happen right after the lock file was read, as another process could. */
  async function afterReading(change: () => void) {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(readFileSync).mockImplementationOnce((...args) => {
      const content = fs.readFileSync(...args);
      change();
      return content;
    });
  }

  it.each([JSON.stringify({ pid: GONE, startedAt: '2026-01-01T00:00:00.000Z' }), String(GONE)])(
    'is replaced without leaving anything: %s',
    (content) => {
      writeFileSync(lockFile, content);
      const unlock = lockDataDir(dataDir);
      expect(readLock()).toEqual(own);
      expect(readdirSync(parent)).toEqual(['pglite.lock']);
      unlock();
      expect(readdirSync(parent)).toEqual([]);
    },
  );

  it('is not mistaken for the lock of whoever replaced it first', async () => {
    writeFileSync(lockFile, String(GONE));
    const winner = JSON.stringify({ pid: process.ppid, startedAt: '2026-01-01T00:00:00.000Z' });
    await afterReading(() => {
      rmSync(lockFile);
      writeFileSync(lockFile, winner);
    });
    expect(() => lockDataDir(dataDir)).toThrow(DatabaseInUseError);
    expect(readFileSync(lockFile, 'utf8')).toBe(winner);
    expect(readdirSync(parent)).toEqual(['pglite.lock']);
  });

  it('is left alone while another process replaces it', () => {
    writeFileSync(lockFile, String(GONE));
    writeFileSync(`${lockFile}.reclaim`, '');
    expect(() => lockDataDir(dataDir)).toThrow(DatabaseInUseError);
    expect(readdirSync(parent)).toEqual(['pglite.lock', 'pglite.lock.reclaim']);
  });

  it('may disappear at any moment', async () => {
    writeFileSync(lockFile, String(GONE));
    await afterReading(() => rmSync(lockFile));
    lockDataDir(dataDir)();

    // Even before it is read.
    writeFileSync(lockFile, String(GONE));
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      rmSync(lockFile);
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    });
    lockDataDir(dataDir)();
    expect(readdirSync(parent)).toEqual([]);
  });

  it('is not looked for again where a new lock may be by now', async () => {
    writeFileSync(lockFile, String(GONE));
    const winner = JSON.stringify({ pid: process.ppid, startedAt: '2026-01-01T00:00:00.000Z' });
    await afterReading(() => rmSync(lockFile));
    // The second look finds nothing, and then somebody else is faster.
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      writeFileSync(lockFile, winner);
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    });
    expect(() => lockDataDir(dataDir)).toThrow(DatabaseInUseError);
    expect(readFileSync(lockFile, 'utf8')).toBe(winner);
  });

  it.each(['ENOENT', 'EPERM', 'EACCES'])('is retried, but not forever, on %s', (code) => {
    writeFileSync(lockFile, String(GONE));
    const fail = () => {
      throw Object.assign(new Error('cannot rename'), { code });
    };
    vi.mocked(renameSync).mockImplementationOnce(fail);
    const unlock = lockDataDir(dataDir);
    expect(readLock()).toEqual(own);
    unlock();

    writeFileSync(lockFile, String(GONE));
    vi.mocked(renameSync).mockClear().mockImplementation(fail);
    try {
      expect(() => lockDataDir(dataDir)).toThrow(DatabaseInUseError);
      expect(renameSync).toHaveBeenCalledTimes(3);
    } finally {
      vi.mocked(renameSync).mockReset();
    }
    expect(readdirSync(parent)).toEqual(['pglite.lock']);
  });
});

describe('opening read-only', () => {
  it('reads what is there, while Postgres refuses every change', async () => {
    const writable = await openLocalDatabase(dataDir);
    await seedDatabase(writable.db);
    const before = await countRows(writable.db);
    await writable.close();

    const { db, close } = await openReadOnly();
    expect(await countRows(db)).toEqual(before);
    for (const change of [
      db.insert(schema.users).values({ email: 'new@example.com', displayName: 'New' }),
      db.update(schema.unifiedPosts).set({ lastTriagedAt: new Date() }),
      db.delete(schema.crmContacts),
      db.execute(sql`create table extra (id int)`),
    ]) {
      // 25006 is read_only_sql_transaction.
      await expect(change).rejects.toMatchObject({ cause: { code: '25006' } });
    }
    expect(await countRows(db)).toEqual(before);
    await close();
  });

  it('never creates a database', async () => {
    await expect(openReadOnly()).rejects.toThrow(DatabaseNotReadyError);
    await expect(openReadOnly()).rejects.toThrow(/Run `pnpm dev` once/);
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(lockFile)).toBe(false);
  });

  it.each([
    ['an older', sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`],
    ['an unprepared', sql`drop schema drizzle cascade`],
  ])('never migrates %s database', async (_name, change) => {
    const writable = await openLocalDatabase(dataDir);
    await writable.db.execute(change);
    await writable.close();
    await expect(openReadOnly()).rejects.toThrow(/out of date\. Run `pnpm dev` once/);
    // And lets go of it, so that the advice can be followed.
    expect(existsSync(lockFile)).toBe(false);
  });
});
