'use client';

import { useState } from 'react';
import type { ContactFilters } from '../../lib/api-client';
import { SUGGESTED_TAGS, tagLabel } from '../../lib/labels';
import { useAccounts, useContacts } from '../../lib/queries';
import { useSettled } from '../../lib/use-settled';
import { useCommentDrawer } from '../comment-drawer';
import { Button, ErrorState, FIELD, Pill, Skeleton } from '../ui';
import { ContactCard } from './contact-card';
import { ContactDrawer, NewContactDrawer } from './contact-drawer';
import { FeedPickerModal } from './feed-picker-modal';
import { ImportContactsModal } from './import-contacts-modal';
import { PipelineBoard } from './pipeline-board';

const OUT_OF_TOUCH_DAYS = 14;
const NO_FILTERS: ContactFilters = {
  search: '',
  tag: null,
  staleDays: null,
  followUpDue: null,
  pipelineTrack: null,
};

function ContactFilterBar({
  filters,
  tags,
  onChange,
}: {
  filters: ContactFilters;
  tags: string[];
  onChange: (filters: ContactFilters) => void;
}) {
  return (
    <div className="space-y-3">
      <input
        type="search"
        aria-label="Search contacts"
        placeholder="Search names, handles and notes"
        maxLength={200}
        value={filters.search}
        onChange={(event) => onChange({ ...filters, search: event.target.value })}
        className={`${FIELD} bg-surface`}
      />
      <div role="group" aria-label="Tag" className="flex flex-wrap gap-2">
        <Pill active={filters.tag === null} onClick={() => onChange({ ...filters, tag: null })}>
          All
        </Pill>
        {[...new Set([...SUGGESTED_TAGS, ...tags])].map((tag) => (
          <Pill
            key={tag}
            active={filters.tag === tag}
            onClick={() => onChange({ ...filters, tag })}
          >
            <span className="truncate">{tagLabel(tag)}</span>
          </Pill>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Pill
          active={filters.followUpDue !== null}
          onClick={() =>
            onChange({ ...filters, followUpDue: filters.followUpDue === null ? true : null })
          }
        >
          Follow-up due
        </Pill>
        <Pill
          active={filters.staleDays !== null}
          onClick={() =>
            onChange({ ...filters, staleDays: filters.staleDays === null ? OUT_OF_TOUCH_DAYS : null })
          }
        >
          Out of touch
        </Pill>
        {filters.staleDays !== null && (
          <p className="text-sm text-muted">
            No interaction in the last {filters.staleDays} days, longest first.
          </p>
        )}
      </div>
    </div>
  );
}

function ContactList({ onOpenContact }: { onOpenContact: (contactId: string) => void }) {
  const [filters, setFilters] = useState<ContactFilters>(NO_FILTERS);
  const search = useSettled(filters.search.trim());
  // Clearing the search applies at once.
  const contacts = useContacts({ ...filters, search: filters.search.trim() && search });
  const pages = contacts.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const isFiltered = Object.values(filters).some((filter) => filter !== null && filter !== '');

  return (
    <>
      <ContactFilterBar filters={filters} tags={pages[0]?.tags ?? []} onChange={setFilters} />

      <div className="mt-4">
        {contacts.isError && !contacts.data ? (
          <ErrorState
            title="Couldn't load your contacts"
            error={contacts.error}
            onRetry={() => void contacts.refetch()}
          />
        ) : !contacts.data ? (
          <Skeleton label="Loading contacts" rows={3} rowClass="h-28" />
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            {isFiltered ? (
              <>
                <p className="font-semibold">No contacts match these filters</p>
                <Button className="mt-4" onClick={() => setFilters(NO_FILTERS)}>
                  Reset filters
                </Button>
              </>
            ) : (
              <>
                <p className="font-semibold">No contacts yet</p>
                <p className="mt-1 text-sm text-muted">
                  Add someone here, or choose "Save to CRM" on a post in your feed.
                </p>
              </>
            )}
          </div>
        ) : (
          <>
            <ul aria-label="Contacts" className="space-y-3">
              {items.map((contact) => (
                <li key={contact.id}>
                  <ContactCard contact={contact} onOpen={() => onOpenContact(contact.id)} />
                </li>
              ))}
            </ul>
            {contacts.hasNextPage && (
              <Button
                className="mt-4 w-full"
                disabled={contacts.isFetchingNextPage}
                onClick={() => void contacts.fetchNextPage()}
              >
                {contacts.isFetchNextPageError
                  ? "Couldn't load more. Try again"
                  : 'Show more contacts'}
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}

const VIEWS = ['List', 'Pipeline'] as const;

export function ContactsScreen({ contactId = null }: { contactId?: string | null }) {
  const [view, setView] = useState<(typeof VIEWS)[number]>('List');
  const [openContactId, setOpenContactId] = useState(contactId);
  const [openModal, setOpenModal] = useState<'new' | 'feed' | 'import' | null>(null);
  const closeModal = () => setOpenModal(null);
  const accounts = useAccounts();
  const { openComments, commentDrawer } = useCommentDrawer(accounts.data);

  return (
    <div className={`mx-auto px-4 pb-10 ${view === 'List' ? 'max-w-2xl' : 'max-w-7xl'}`}>
      <header className="flex flex-wrap items-center gap-3 pt-5 pb-4">
        <h1 className="text-xl font-bold tracking-tight">Contacts</h1>
        <div role="group" aria-label="View" className="flex gap-2">
          {VIEWS.map((option) => (
            <Pill key={option} active={option === view} onClick={() => setView(option)}>
              {option}
            </Pill>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button onClick={() => setOpenModal('feed')}>Manage feed contacts</Button>
          <Button onClick={() => setOpenModal('import')}>Import contacts</Button>
          <Button variant="primary" onClick={() => setOpenModal('new')}>
            New contact
          </Button>
        </div>
      </header>

      <main>
        {view === 'List' ? (
          <ContactList onOpenContact={setOpenContactId} />
        ) : (
          <PipelineBoard onOpenContact={setOpenContactId} />
        )}
      </main>

      {openContactId && (
        <ContactDrawer
          key={openContactId}
          contactId={openContactId}
          onOpenPost={openComments}
          onClose={() => {
            setOpenContactId(null);
            // So that reloading does not open the contact again.
            if (contactId) window.history.replaceState(null, '', '/contacts');
          }}
        />
      )}
      {openModal === 'new' && <NewContactDrawer onClose={closeModal} />}
      {openModal === 'feed' && <FeedPickerModal onClose={closeModal} />}
      {openModal === 'import' && <ImportContactsModal onClose={closeModal} />}
      {commentDrawer}
    </div>
  );
}
