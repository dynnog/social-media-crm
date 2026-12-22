'use client';

import type { FeedPost } from '@social-crm/core';
import { useState } from 'react';
import type { FeedFilters } from '../lib/api-client';
import { useAccounts, useFeed } from '../lib/queries';
import { CommentDrawer } from './comment-drawer';
import { FeedList } from './feed-list';
import { FilterBar, NO_FILTERS } from './filter-bar';
import { ErrorState, Skeleton } from './ui';

export function FeedScreen() {
  const [filters, setFilters] = useState<FeedFilters>(NO_FILTERS);
  const [openPost, setOpenPost] = useState<FeedPost | null>(null);
  // Kept per post, so closing the drawer by accident does not lose what was typed.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const accounts = useAccounts();
  const feed = useFeed(filters);

  const changeFilters = (next: FeedFilters) => {
    setFilters(next);
    window.scrollTo(0, 0);
  };

  const failed = [accounts, feed].filter((query) => query.isError && !query.data);

  return (
    <div className="mx-auto max-w-2xl px-4 pb-10">
      <header className="top-0 z-10 -mx-4 bg-canvas px-4 pt-5 pb-3 sm:sticky">
        <h1 className="mb-3 text-xl font-bold tracking-tight">Feed</h1>
        <FilterBar filters={filters} accounts={accounts.data ?? []} onChange={changeFilters} />
      </header>

      <main>
        {failed.length > 0 ? (
          <ErrorState
            title="Couldn't load your feed"
            error={failed[0]?.error ?? null}
            onRetry={() => failed.forEach((query) => void query.refetch())}
          />
        ) : feed.data && accounts.data ? (
          <FeedList
            feed={feed}
            accounts={accounts.data}
            onOpenComments={setOpenPost}
            onResetFilters={() => changeFilters(NO_FILTERS)}
          />
        ) : (
          <Skeleton label="Loading posts" rows={4} rowClass="h-44" />
        )}
      </main>

      {openPost && (
        <CommentDrawer
          key={openPost.id}
          post={openPost}
          account={accounts.data?.find((account) => account.id === openPost.connectedAccountId)}
          draft={drafts[openPost.id] ?? ''}
          onDraftChange={(draft) =>
            setDrafts((current) => ({ ...current, [openPost.id]: draft }))
          }
          onClose={() => setOpenPost(null)}
        />
      )}
    </div>
  );
}
