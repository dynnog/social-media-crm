'use client';

import type { FeedPost } from '@social-crm/core';
import { useState } from 'react';
import type { FeedFilters } from '../lib/api-client';
import { useAccounts, useContact, useFeed } from '../lib/queries';
import { useCommentDrawer } from './comment-drawer';
import { contactFrom, NewContactDrawer } from './contacts/contact-drawer';
import { FeedList } from './feed-list';
import { FilterBar, NO_FILTERS } from './filter-bar';
import { StatusPanel } from './status-panel';
import { Button, ErrorState, Skeleton } from './ui';

/** Says whose posts are shown when the feed was opened from a contact. */
function ContactFilter({ contactId, onClear }: { contactId: string; onClear: () => void }) {
  const contact = useContact(contactId);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 text-sm">
      <p>
        Showing posts by <strong>{contact.data?.displayName ?? 'one contact'}</strong>
      </p>
      <Button onClick={onClear}>Show everyone</Button>
    </div>
  );
}

export function FeedScreen({
  contactId = null,
  needsReply = null,
}: {
  contactId?: string | null;
  needsReply?: true | null;
}) {
  const [filters, setFilters] = useState<FeedFilters>({ ...NO_FILTERS, contactId, needsReply });
  const [authorToSave, setAuthorToSave] = useState<FeedPost | null>(null);
  const accounts = useAccounts();
  const feed = useFeed(filters);
  const { openComments, commentDrawer } = useCommentDrawer(accounts.data);

  const changeFilters = (next: FeedFilters) => {
    setFilters(next);
    window.scrollTo(0, 0);
    // So that reloading does not bring back a filter that came with the link.
    if ((contactId && !next.contactId) || (needsReply && !next.needsReply)) window.history.replaceState(null, '', '/');
  };

  const failed = [accounts, feed].filter((query) => query.isError && !query.data);

  return (
    <div className="mx-auto max-w-2xl px-4 pb-10">
      <StatusPanel accounts={accounts.data ?? []} />
      <div className="top-0 z-10 -mx-4 bg-canvas px-4 pt-3 pb-3 sm:sticky">
        <FilterBar
          filters={filters}
          accounts={accounts.data ?? []}
          needsReplyCount={feed.data?.pages.at(-1)?.needsReplyCount}
          onChange={changeFilters}
        />
        {filters.contactId && (
          <ContactFilter
            contactId={filters.contactId}
            onClear={() => changeFilters({ ...filters, contactId: null })}
          />
        )}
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
            onOpenComments={openComments}
            onSaveAuthor={setAuthorToSave}
            isFiltered={Object.values(filters).some((filter) => filter !== null)}
            isTriaging={filters.needsReply !== null}
            onResetFilters={() => changeFilters(NO_FILTERS)}
          />
        ) : (
          <Skeleton label="Loading posts" rows={4} rowClass="h-44" />
        )}
      </main>

      {commentDrawer}
      {authorToSave && (
        <NewContactDrawer
          initial={contactFrom(authorToSave)}
          onClose={() => setAuthorToSave(null)}
        />
      )}
    </div>
  );
}
