import {
  AuthExpiredError,
  ConflictError,
  DomainError,
  NotFoundError,
  RateLimitError,
  ReadBudgetExceededError,
  SpendLimitError,
  syncInputSchema,
  type AccountSyncResult,
  type AdapterRegistry,
  type ConnectedAccount,
  type FeedSourceType,
  type PostPage,
  type ReadBudget,
  type Repositories,
  type SyncInput,
  type SyncReport,
  type SyncStatus,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

const POSTS_PER_PAGE = 20;
/** Bounds how far back one sync reaches when there are many new posts. */
const MAX_PAGES = 3;
const MAX_THREADS_PER_PAGE = 10;
const COMMENTS_PER_PAGE = 50;
const MAX_COMMENT_PAGES = 4;

export interface ReadLimits {
  perSync: number;
  perDay: number;
}

export interface SyncService {
  /**
   * Pulls new posts and comments into the database, which is all the feed reads
   * from. One account's failure does not stop the others: each reports its own
   * status, and whatever was fetched before a problem is kept.
   */
  sync(input: SyncInput): Promise<SyncReport>;
}

export function createSyncService(deps: {
  repositories: Repositories;
  adapters: AdapterRegistry;
  /** X bills per item read, so reading stops at these limits. */
  xReadLimits: ReadLimits;
  now: () => Date;
  /** Receives unexpected errors, whose details are not shown to the user. */
  reportError: (error: unknown) => void;
}): SyncService {
  const { adapters, now } = deps;
  const { accounts, posts, comments, contacts, syncStates, usage } = deps.repositories;
  const running = new Set<string>();

  /** Shared by all X accounts in one sync. Every reservation also counts towards the day. */
  function createXBudget(userId: string): ReadBudget {
    const today = () => ({
      userId,
      platform: 'x' as const,
      day: now().toISOString().slice(0, 10),
    });
    let used = 0;
    return {
      async reserve(wanted, minimum) {
        const allowed = Math.min(wanted, deps.xReadLimits.perSync - used);
        if (allowed < minimum) return null;
        const granted = await usage.reserve(today(), allowed, minimum, deps.xReadLimits.perDay);
        used += granted ?? 0;
        return granted;
      },
      async release(unused) {
        used -= unused;
        await usage.release(today(), unused);
      },
    };
  }

  async function syncAccount(
    account: ConnectedAccount,
    readsWatchlist: boolean,
    budget: ReadBudget | undefined,
  ): Promise<AccountSyncResult> {
    const adapter = adapters.get(account.platform);
    const newestPostIds = { ...(await syncStates.find(account.id))?.newestPostIds };
    let newPosts = 0;
    let newComments = 0;

    /**
     * Reads the threads whose comment count changed. The count is only recorded once
     * its thread has been read, so an interrupted sync picks it up again next time.
     */
    const readThreads = async (page: PostPage, source: FeedSourceType) => {
      const counts = new Map(page.metrics.map((metric) => [metric.postId, metric.comments]));
      const known = await posts.latestCommentCounts(page.items.map((post) => post.id));
      const changed = page.items.filter((post) => {
        const current = counts.get(post.id) ?? null;
        return source !== 'watchlist' && current !== 0 && (current === null || current !== known.get(post.id));
      });
      const unread = new Set<string | null>(changed.map((post) => post.id));
      try {
        for (const post of changed.slice(0, MAX_THREADS_PER_PAGE)) {
          let cursor: string | null = null;
          for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
            const thread: Awaited<ReturnType<typeof adapter.fetchComments>> =
              await adapter.fetchComments(account, post, {
                limit: Math.min(counts.get(post.id) ?? COMMENTS_PER_PAGE, COMMENTS_PER_PAGE),
                cursor,
                budget,
              });
            newComments += await comments.saveMany(thread.items);
            cursor = thread.nextCursor;
            if (!cursor) break;
          }
          unread.delete(post.id);
        }
      } finally {
        await posts.saveMetrics(
          page.metrics.map((metric) =>
            unread.has(metric.postId) ? { ...metric, comments: null } : metric,
          ),
        );
      }
    };

    const readPosts = async (source: FeedSourceType, watchedHandle?: string) => {
      const key = watchedHandle ? `${source}:${watchedHandle}` : source;
      // Own posts are always read again, to update their counts and find new comments.
      const sinceId = source === 'owned' ? undefined : newestPostIds[key];
      const maxPages = source === 'mention' ? MAX_PAGES : 1;
      let newest: string | undefined;
      let cursor: string | null = null;
      for (let index = 0; index < maxPages; index += 1) {
        const page: PostPage = await adapter.fetchPosts(account, {
          sourceType: source,
          watchedHandle,
          sinceId,
          cursor,
          limit: POSTS_PER_PAGE,
          budget,
        });
        newPosts += await posts.saveMany(page.items);
        await readThreads(page, source);
        newest ??= page.items[0]?.platformPostId;
        cursor = page.nextCursor;
        if (!cursor || page.items.some((post) => post.platformPostId === sinceId)) break;
      }
      // Only moved once every page was read, so an interrupted sync leaves no gap.
      if (newest) newestPostIds[key] = newest;
    };

    let status: SyncStatus = 'ok';
    let message: string | null = null;
    let errorCode: string | null = null;
    try {
      // The most valuable first, in case the read limit is reached.
      await readPosts('owned');
      await readPosts('mention');
      if (readsWatchlist) {
        for (const handle of await contacts.listWatchedHandles(account.userId, account.platform)) {
          await readPosts('watchlist', handle);
        }
      }
    } catch (error) {
      status = statusOf(error);
      const isExpected = error instanceof DomainError;
      message = isExpected ? error.message : 'Something went wrong while syncing.';
      errorCode = isExpected ? error.code : 'INTERNAL';
      if (!isExpected) deps.reportError(error);
      if (status === 'auth_expired') await accounts.setStatus(account.id, 'expired');
    }
    const at = now().toISOString();
    await syncStates.save(account.id, { newestPostIds, at, status, errorCode });
    return { connectedAccountId: account.id, status, newPosts, newComments, message };
  }

  return {
    async sync(input) {
      const { userId, connectedAccountId } = parseInput(syncInputSchema, input);
      const all = await accounts.list(userId);
      const selected = connectedAccountId
        ? all.filter((account) => account.id === connectedAccountId)
        : all;
      if (connectedAccountId && selected.length === 0) {
        throw new NotFoundError('account', connectedAccountId);
      }
      // Two syncs at once would pay for the same reads twice.
      if (running.has(userId)) throw new ConflictError('A sync is already running');
      running.add(userId);
      try {
        const xBudget = createXBudget(userId);
        const results: AccountSyncResult[] = [];
        for (const account of selected) {
          if (account.status !== 'active') {
            results.push({
              connectedAccountId: account.id,
              status: 'auth_expired',
              newPosts: 0,
              newComments: 0,
              message: new AuthExpiredError(account.platform, account.id).message,
            });
            continue;
          }
          // One account per platform reads the watchlist, so it is not paid for twice.
          const watcher = all.find(
            (other) => other.platform === account.platform && other.status === 'active',
          );
          const budget = account.platform === 'x' ? xBudget : undefined;
          results.push(await syncAccount(account, watcher?.id === account.id, budget));
        }
        const total = (key: 'newPosts' | 'newComments') =>
          results.reduce((sum, result) => sum + result[key], 0);
        return {
          accounts: results,
          newPosts: total('newPosts'),
          newComments: total('newComments'),
          budgetLimited: results.some((result) => result.status === 'budget_limited'),
        };
      } finally {
        running.delete(userId);
      }
    },
  };
}

function statusOf(error: unknown): SyncStatus {
  if (error instanceof ReadBudgetExceededError || error instanceof SpendLimitError) {
    return 'budget_limited';
  }
  if (error instanceof RateLimitError) return 'rate_limited';
  if (error instanceof AuthExpiredError) return 'auth_expired';
  return 'failed';
}
