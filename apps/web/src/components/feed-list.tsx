import type { ConnectedAccount, FeedPost } from '@social-crm/core';
import { useEffect, useRef } from 'react';
import type { useFeed } from '../lib/queries';
import { FeedCard } from './feed-card';
import { Button, ErrorState } from './ui';

export function FeedList({
  feed,
  accounts,
  isFiltered,
  isTriaging,
  onOpenComments,
  onSaveAuthor,
  onResetFilters,
}: {
  feed: ReturnType<typeof useFeed> & { data: object };
  accounts: ConnectedAccount[];
  isFiltered: boolean;
  /** Showing only posts that need a reply. */
  isTriaging: boolean;
  onOpenComments: (post: FeedPost) => void;
  onSaveAuthor: (post: FeedPost) => void;
  onResetFilters: () => void;
}) {
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = feed;
  const endOfList = useRef<HTMLDivElement>(null);

  // After a failed page, wait for the user instead of requesting it in a loop.
  const canAutoLoad = hasNextPage && !isFetchingNextPage && !isFetchNextPageError;
  useEffect(() => {
    if (!canAutoLoad || !endOfList.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: '400px' },
    );
    observer.observe(endOfList.current);
    return () => observer.disconnect();
  }, [canAutoLoad, fetchNextPage]);

  const posts = feed.data.pages.flatMap((page) => page.items);
  if (posts.length === 0 && !isFiltered) {
    return (
      <div className="rounded-xl border border-line bg-surface p-8 text-center">
        <p className="font-semibold">No posts yet</p>
        <p className="mt-1 text-sm text-muted">
          {accounts.length === 0
            ? 'Connect an account above, then sync to load its posts.'
            : 'Sync to load posts from your accounts.'}
        </p>
      </div>
    );
  }
  if (posts.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface p-8 text-center">
        <p className="font-semibold">
          {isTriaging ? "You're all caught up" : 'No posts match these filters'}
        </p>
        {isTriaging && (
          <p className="mt-1 text-sm text-muted">No comments here are waiting for a reply.</p>
        )}
        <Button className="mt-4" onClick={onResetFilters}>
          {isTriaging ? 'Show all posts' : 'Reset filters'}
        </Button>
      </div>
    );
  }

  return (
    <>
      <ol className="space-y-3">
        {posts.map((post) => (
          <li key={post.id}>
            <FeedCard
              post={post}
              account={accounts.find((account) => account.id === post.connectedAccountId)}
              onOpenComments={() => onOpenComments(post)}
              onSaveAuthor={() => onSaveAuthor(post)}
            />
          </li>
        ))}
      </ol>
      <div ref={endOfList} className="py-6 text-center">
        {isFetchNextPageError ? (
          <ErrorState
            title="Couldn't load more posts"
            error={feed.error}
            onRetry={() => void fetchNextPage()}
          />
        ) : hasNextPage ? (
          <Button disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        ) : (
          <p className="text-sm text-muted">You've reached the end.</p>
        )}
      </div>
    </>
  );
}
