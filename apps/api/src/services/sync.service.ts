import {
  AuthExpiredError,
  ConflictError,
  DomainError,
  NotFoundError,
  RateLimitError,
  SpendCapReachedError,
  SpendLimitError,
  syncInputSchema,
  type AccountSyncResult,
  type AdapterRegistry,
  type ConnectedAccount,
  type FeedSourceType,
  type IsoTimestamp,
  type PostPage,
  type Repositories,
  type SpendBudget,
  type SyncInput,
  type SyncOutcome,
  type SyncReport,
  type SyncStatus,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';
import { accountLimitError, type PlanService, type UserLimits } from './plan.service.js';
import { createXBudget } from './x-budget.js';

const POSTS_PER_PAGE = 20;
/** Bounds how far back one sync reaches when there are many new posts. */
const MAX_PAGES = 3;
const MAX_THREADS_PER_PAGE = 10;
const COMMENTS_PER_PAGE = 50;
const MAX_COMMENT_PAGES = 4;
const DAY_MS = 86_400_000;
/**
 * Where every post that is read costs money, own posts are read once. After that, the counts
 * of a few recent ones are looked at again now and then, because a changed count is how new
 * comments are found. That is at most 10 posts a day.
 */
const REFRESH = { maxPosts: 5, afterMs: DAY_MS / 2, publishedWithinMs: 3 * DAY_MS };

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
  /** X bills for what is read, so reading stops at the limits from here. */
  plans: PlanService;
  /** Older posts by watched accounts are not read. */
  watchlistWindowDays: number;
  now: () => Date;
  /** Receives unexpected errors, whose details are not shown to the user. */
  reportError: (error: unknown) => void;
}): SyncService {
  const { adapters, now, plans } = deps;
  const { accounts, posts, comments, contacts, syncStates, usage } = deps.repositories;
  const running = new Set<string>();

  async function syncAccount(
    account: ConnectedAccount,
    readsWatchlist: boolean,
    budget: SpendBudget | undefined,
    limits: UserLimits,
  ): Promise<AccountSyncResult> {
    const { userId } = account;
    const adapter = adapters.get(account.platform);
    const paysForPosts = adapter.fetchMetrics !== undefined;
    const newestPostIds = { ...(await syncStates.find(userId, account.id))?.newestPostIds };
    let newPosts = 0;
    let newComments = 0;

    /**
     * Reads the threads whose comment count changed. The count is only recorded once
     * its thread has been read, so an interrupted sync picks it up again next time.
     */
    const readThreads = async (
      page: Pick<PostPage, 'items' | 'metrics'>,
      source: FeedSourceType,
    ) => {
      const counts = new Map(page.metrics.map((metric) => [metric.postId, metric.comments]));
      const known = await posts.latestCommentCounts(userId, page.items.map((post) => post.id));
      const changed = page.items.filter((post) => {
        const current = counts.get(post.id) ?? null;
        return source !== 'watchlist' && current !== 0 && (current === null || current !== known.get(post.id));
      });
      const unread = new Set<string | null>(changed.map((post) => post.id));
      // Posts that are read only once have no next time for the rest.
      const maxThreads = paysForPosts ? changed.length : MAX_THREADS_PER_PAGE;
      try {
        for (const post of changed.slice(0, maxThreads)) {
          let cursor: string | null = null;
          for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
            const thread: Awaited<ReturnType<typeof adapter.fetchComments>> =
              await adapter.fetchComments(account, post, {
                limit: Math.min(counts.get(post.id) ?? COMMENTS_PER_PAGE, COMMENTS_PER_PAGE),
                cursor,
                budget,
              });
            newComments += await comments.saveMany(userId, thread.items);
            cursor = thread.nextCursor;
            if (!cursor) break;
          }
          unread.delete(post.id);
        }
      } finally {
        await posts.saveMetrics(
          userId,
          page.metrics.map((metric) =>
            unread.has(metric.postId) ? { ...metric, comments: null } : metric,
          ),
        );
      }
    };

    const readPosts = async (
      source: FeedSourceType,
      watched: { handle?: string; since?: IsoTimestamp } = {},
    ) => {
      const { handle: watchedHandle, since } = watched;
      const key = watchedHandle ? `${source}:${watchedHandle}` : source;
      // Where that is free, own posts are read again, for new counts and comments.
      const sinceId = source === 'owned' && !paysForPosts ? undefined : newestPostIds[key];
      const isCatchingUp = source === 'owned' && sinceId !== undefined;
      const maxPages = source === 'mention' || isCatchingUp ? MAX_PAGES : 1;
      let newest: string | undefined;
      let cursor: string | null = null;
      for (let index = 0; index < maxPages; index += 1) {
        const page: PostPage = await adapter.fetchPosts(account, {
          sourceType: source,
          watchedHandle,
          sinceId,
          since,
          cursor,
          limit: POSTS_PER_PAGE,
          budget,
        });
        newPosts += await posts.saveMany(userId, page.items);
        await readThreads(page, source);
        newest ??= page.items[0]?.platformPostId;
        cursor = page.nextCursor;
        if (!cursor || page.items.some((post) => post.platformPostId === sinceId)) break;
      }
      // Only moved once every page was read, so an interrupted sync leaves no gap.
      if (newest) newestPostIds[key] = newest;
    };

    /** In place of reading own posts again, where that costs money. See `REFRESH`. */
    const refreshOwnPosts = async () => {
      if (!adapter.fetchMetrics) return;
      const before = (ms: number) => new Date(now().getTime() - ms).toISOString();
      const outdated = await posts.listOutdated({
        userId,
        accountId: account.id,
        publishedSince: before(REFRESH.publishedWithinMs),
        countedBefore: before(REFRESH.afterMs),
        limit: REFRESH.maxPosts,
      });
      if (outdated.length === 0) return;
      const metrics = await adapter.fetchMetrics(account, outdated, { budget });
      const counted = new Set(metrics.map((metric) => metric.postId));
      await readThreads({ items: outdated.filter(({ id }) => counted.has(id)), metrics }, 'owned');
    };

    let status: SyncStatus = 'ok';
    let message: string | null = null;
    let errorCode: string | null = null;
    try {
      // The most valuable first, in case the spending limit is reached.
      await readPosts('owned');
      await refreshOwnPosts();
      await readPosts('mention');
      if (readsWatchlist) {
        const since = new Date(now().getTime() - deps.watchlistWindowDays * DAY_MS).toISOString();
        const watched = await contacts.listWatchedHandles(
          userId,
          account.platform,
          limits.watchedContacts,
        );
        const limit = account.platform === 'x' ? limits.xWatchlistAccounts : watched.length;
        for (const handle of watched.slice(0, limit)) {
          await readPosts('watchlist', { handle, since });
        }
        if (watched.length > limit) {
          message = `You watch ${watched.length} X accounts, but only the first ${limit} by handle are read, because X charges for each. Take some out of your feed to choose which.`;
        }
      }
    } catch (error) {
      status = statusOf(error);
      const isExpected = error instanceof DomainError;
      message = isExpected ? error.message : 'Something went wrong while syncing.';
      errorCode = isExpected ? error.code : 'INTERNAL';
      if (!isExpected) deps.reportError(error);
      if (status === 'auth_expired') await accounts.setStatus(userId, account.id, 'expired');
    }
    const at = now().toISOString();
    await syncStates.save(userId, account.id, { newestPostIds, at, status, errorCode });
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
        const results: AccountSyncResult[] = [];
        const limits = await plans.limitsOf(userId);
        const usable = await plans.usableAccounts(userId, limits);
        const skip = ({ id }: ConnectedAccount, status: SyncOutcome, { message }: Error) =>
          results.push({ connectedAccountId: id, status, newPosts: 0, newComments: 0, message });
        for (const account of selected) {
          if (!usable.has(account.id)) {
            skip(account, 'plan_limited', accountLimitError(limits, account.platform));
            continue;
          }
          if (account.status !== 'active') {
            skip(account, 'auth_expired', new AuthExpiredError(account.platform, account.id));
            continue;
          }
          // One account per platform reads the watchlist, so it is not paid for twice.
          const watcher = all.find(
            (other) =>
              other.platform === account.platform &&
              other.status === 'active' &&
              usable.has(other.id),
          );
          const budget =
            account.platform === 'x'
              ? createXBudget({ usage, account, limits: limits.xSpend, now })
              : undefined;
          results.push(await syncAccount(account, watcher?.id === account.id, budget, limits));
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
  if (error instanceof SpendCapReachedError || error instanceof SpendLimitError) {
    return 'budget_limited';
  }
  if (error instanceof RateLimitError) return 'rate_limited';
  if (error instanceof AuthExpiredError) return 'auth_expired';
  return 'failed';
}
