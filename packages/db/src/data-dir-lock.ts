import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 10;

/** Another program is using the database directory. Shown to the user as it is. */
export class DatabaseInUseError extends Error {
  override readonly name = 'DatabaseInUseError';
}

/** Held by this process, to tell them from those of an earlier process with the same id. */
const held = new Set<string>();

const codeOf = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined;

/** Windows says so too while another process is deleting or moving the file. */
const isDenied = (error: unknown): boolean => ['EPERM', 'EACCES'].includes(String(codeOf(error)));

/** Whether the file is new. Only one process can create it. */
function create(path: string): boolean {
  const content = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
  try {
    writeFileSync(path, content, { flag: 'wx' });
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  }
}

/** The process that wrote a lock file: `{ pid }`, or only its number in older ones. */
function parsePid(content: string): number | null {
  try {
    const parsed: unknown = JSON.parse(content);
    const pid = typeof parsed === 'object' && parsed && 'pid' in parsed ? parsed.pid : parsed;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function stateOf(path: string): 'free' | 'held' | 'stale' {
  let pid: number | null;
  try {
    pid = parsePid(readFileSync(path, 'utf8'));
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return 'free';
    if (isDenied(error)) return 'held';
    throw error;
  }
  // Unreadable, so better safe than sorry.
  if (pid === null) return 'held';
  if (pid === process.pid) return held.has(path) ? 'held' : 'stale';
  try {
    // Sends nothing, only looks whether the process is there.
    process.kill(pid, 0);
    return 'held';
  } catch (error) {
    return codeOf(error) === 'ESRCH' ? 'stale' : 'held';
  }
}

/**
 * Removes a lock that nobody holds, unless another process is just doing that. Moving it is
 * not enough to be safe: by then, the file can be the new lock of whoever was faster. So only
 * the process that created the guard may move one, and it looks at the lock again first. A
 * lock that is stale then stays so, because nobody else may replace it.
 */
function reclaim(path: string, attempt: number): void {
  const guard = `${path}.reclaim`;
  if (!create(guard)) return;
  try {
    if (stateOf(path) !== 'stale') return;
    const stale = `${path}.stale.${process.pid}.${Date.now()}.${attempt}`;
    renameSync(path, stale);
    rmSync(stale, { force: true });
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
  } finally {
    rmSync(guard, { force: true });
  }
}

/** Blocks, because the lock is also needed where nothing can be awaited. */
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAY_MS);

/**
 * Reserves a PGlite directory for this process, with a file next to it. PGlite itself does
 * not notice a second process, and each then silently overwrites what the other one saved.
 * What a crashed process left behind is cleaned up. Returns a function that gives it back.
 */
export function lockDataDir(dataDir: string): () => void {
  const path = `${resolve(dataDir)}.lock`;
  for (let attempt = 1; ; attempt++) {
    const isLast = attempt > MAX_RETRIES;
    try {
      if (create(path)) break;
      const state = stateOf(path);
      if (state === 'held' || isLast) {
        throw new DatabaseInUseError(
          `Another program is using the database in ${dataDir}. Only one can at a time, so stop ` +
            `\`pnpm dev\` or the MCP server first. If nothing is running, delete ${path} and, if ` +
            `it exists, ${path}.reclaim.`,
        );
      }
      if (state === 'stale') reclaim(path, attempt);
    } catch (error) {
      // If it stays that way, this process may not write here at all.
      if (!isDenied(error) || isLast) throw error;
      pause();
    }
  }
  held.add(path);
  const release = () => {
    if (held.delete(path)) rmSync(path, { force: true });
  };
  process.once('exit', release);
  return () => {
    process.off('exit', release);
    release();
  };
}
