'use client';

import type { FeedPost } from '@social-crm/core';
import { useState } from 'react';
import type { FeedFilters } from '../lib/api-client';
import { createDraft, useAccounts, useFeed, type Draft } from '../lib/queries';
import { CommentDrawer } from './comment-drawer';
import { FeedList } from './feed-list';
import { FilterBar, NO_FILTERS } from './filter-bar';
import { StatusPanel } from './status-panel';
import { ErrorState, Skeleton } from './ui';

export function FeedScreen() {
  const [filters, setFilters] = useState<FeedFilters>(NO_FILTERS);
  const [openPost, setOpenPost] = useState<FeedPost | null>(null);
  // Kept per post, so closing the drawer loses neither the text nor the key that stops
  // an interrupted reply from being posted twice.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [emptyDraft] = useState(() => createDraft(''));
  const accounts = useAccounts();
  const feed = useFeed(filters);

  const changeFilters = (next: FeedFilters) => {
    setFilters(next);
    window.scrollTo(0, 0);
  };

  const failed = [accounts, feed].filter((query) => query.isError && !query.data);

  return (
    <div className="mx-auto max-w-2xl px-4 pb-10">
      <StatusPanel accounts={accounts.data ?? []} />
      <div className="top-0 z-10 -mx-4 bg-canvas px-4 pt-3 pb-3 sm:sticky">
        <FilterBar filters={filters} accounts={accounts.data ?? []} onChange={changeFilters} />
      </div>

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
            isFiltered={Object.values(filters).some((filter) => filter !== null)}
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
          draft={drafts[openPost.id] ?? emptyDraft}
          onDraftChange={(text) =>
            setDrafts((current) => ({ ...current, [openPost.id]: createDraft(text) }))
          }
          onClose={() => setOpenPost(null)}
        />
      )}
    </div>
  );
}
