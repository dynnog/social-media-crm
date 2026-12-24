import {
  describeWatchlistLimit,
  MAX_FEED_SELECTION,
  WATCHLIST_TAG,
  type CrmContact,
} from '@social-crm/core';
import { useState } from 'react';
import { useContacts, useFeedSelection, useUsage } from '../../lib/queries';
import { useSettled } from '../../lib/use-settled';
import { Button, Drawer, ErrorState, ErrorText, FIELD, Pill, Skeleton, TEXT_BUTTON } from '../ui';
import { HandleBadge } from './badges';

const PAGE_SIZE = 100;

function FeedPicker({ onDone }: { onDone: () => void }) {
  const [search, setSearch] = useState('');
  const [showsChosenOnly, setShowsChosenOnly] = useState(false);
  /** Only what differs from what is stored. */
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  const settled = useSettled(search.trim());
  const contacts = useContacts(
    {
      search: search.trim() && settled,
      tag: showsChosenOnly ? WATCHLIST_TAG : null,
      staleDays: null,
      followUpDue: null,
      pipelineTrack: null,
    },
    PAGE_SIZE,
  );
  const selection = useFeedSelection(onDone);
  const usage = useUsage();
  const limitNotice = usage.data ? describeWatchlistLimit(usage.data) : null;
  const items = (contacts.data?.pages ?? []).flatMap((page) => page.items);

  const choose = (chosen: readonly CrmContact[], isIncluded: boolean) => {
    const next = new Map(changes);
    for (const { id, tags } of chosen) {
      if (tags.includes(WATCHLIST_TAG) === isIncluded) next.delete(id);
      else next.set(id, isIncluded);
    }
    setChanges(next);
  };
  const idsOf = (isIncluded: boolean) =>
    [...changes].flatMap(([id, value]) => (value === isIncluded ? [id] : []));
  const isTooMany = changes.size > MAX_FEED_SELECTION;

  return (
    <>
      <div className="space-y-3 border-b border-line p-4">
        <p className="text-sm text-muted">
          Each sync adds new posts by the people you choose. Reading posts from X costs money.
        </p>
        {limitNotice && (
          <p role="alert" className="text-sm text-danger">
            {limitNotice}
          </p>
        )}
        <input
          type="search"
          aria-label="Search contacts to show"
          placeholder="Search names, handles and notes"
          maxLength={200}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className={FIELD}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Pill active={showsChosenOnly} onClick={() => setShowsChosenOnly(!showsChosenOnly)}>
            In feed now
          </Pill>
          <button type="button" className={TEXT_BUTTON} onClick={() => choose(items, true)}>
            Select all shown
          </button>
          <button type="button" className={TEXT_BUTTON} onClick={() => choose(items, false)}>
            Clear all shown
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {contacts.isError && !contacts.data ? (
          <ErrorState
            title="Couldn't load your contacts"
            error={contacts.error}
            onRetry={() => void contacts.refetch()}
          />
        ) : !contacts.data ? (
          <Skeleton label="Loading contacts" rows={4} rowClass="h-12" />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted">No contacts match.</p>
        ) : (
          <>
            <ul aria-label="Contacts to show in the feed" className="space-y-1">
              {items.map((contact) => (
                <li key={contact.id}>
                  <label className="flex items-start gap-3 rounded-lg p-2 hover:bg-canvas">
                    <input
                      type="checkbox"
                      checked={changes.get(contact.id) ?? contact.tags.includes(WATCHLIST_TAG)}
                      onChange={(event) => choose([contact], event.target.checked)}
                      className="mt-1 size-4 shrink-0 accent-accent"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold break-words">
                        {contact.displayName}
                      </span>
                      <span className="flex flex-wrap gap-x-3 text-muted">
                        {contact.handles.map((handle) => (
                          <HandleBadge
                            key={`${handle.platform}:${handle.handle}`}
                            {...handle}
                            isLink={false}
                          />
                        ))}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {contacts.hasNextPage && (
              <Button
                className="mt-4 w-full"
                disabled={contacts.isFetchingNextPage}
                onClick={() => void contacts.fetchNextPage()}
              >
                Show more contacts
              </Button>
            )}
          </>
        )}
      </div>
      <footer className="border-t border-line p-4">
        {selection.isError && (
          <p role="alert" className="mb-3 text-sm text-danger">
            Couldn't save it. <ErrorText error={selection.error} />
          </p>
        )}
        <div className="flex items-center gap-3">
          <p role="status" className={`mr-auto text-sm ${isTooMany ? 'text-danger' : 'text-muted'}`}>
            {isTooMany
              ? `Change at most ${MAX_FEED_SELECTION} at once`
              : changes.size > 0 && `${changes.size} changed`}
          </p>
          <Button onClick={onDone}>Cancel</Button>
          <Button
            variant="primary"
            disabled={changes.size === 0 || isTooMany || selection.isPending}
            onClick={() => selection.mutate({ includeIds: idsOf(true), excludeIds: idsOf(false) })}
          >
            {selection.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </footer>
    </>
  );
}

/** Chooses for many contacts at once whether sync reads their posts. */
export function FeedPickerModal({ onClose }: { onClose: () => void }) {
  return (
    <Drawer title="Contacts in your feed" closeOnBackdrop={false} onClose={onClose}>
      {(close) => <FeedPicker onDone={close} />}
    </Drawer>
  );
}
