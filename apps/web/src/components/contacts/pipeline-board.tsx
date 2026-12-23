import {
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  PIPELINE_TRACKS,
  stagesOf,
  type CrmContact,
  type PipelineTrack,
} from '@social-crm/core';
import { useEffect, useState } from 'react';
import { useContacts } from '../../lib/queries';
import { ErrorState, Pill, Skeleton } from '../ui';
import { FollowUpBadge, HandleBadge } from './badges';
import { StageSelect } from './stage-select';

const PAGE_SIZE = 100;

function BoardCard({
  contact,
  hasJustMoved,
  onOpen,
  onMoved,
}: {
  contact: CrmContact;
  hasJustMoved: boolean;
  onOpen: () => void;
  onMoved: () => void;
}) {
  return (
    <article
      aria-label={contact.displayName}
      className="space-y-2 rounded-xl border border-line bg-surface p-3"
    >
      <h3 className="font-semibold break-words">
        <button
          type="button"
          onClick={onOpen}
          className="min-h-6 text-left underline-offset-4 hover:underline"
        >
          {contact.displayName}
        </button>
      </h3>
      {contact.handles.length > 0 && (
        <ul aria-label="Handles" className="space-y-1">
          {contact.handles.map((handle) => (
            <li key={`${handle.platform}:${handle.handle}`}>
              <HandleBadge {...handle} />
            </li>
          ))}
        </ul>
      )}
      <FollowUpBadge contact={contact} />
      <StageSelect contact={contact} autoFocus={hasJustMoved} onMoved={onMoved} />
    </article>
  );
}

/** The contacts in one track, in a column for each stage. */
export function PipelineBoard({ onOpenContact }: { onOpenContact: (contactId: string) => void }) {
  const [track, setTrack] = useState<PipelineTrack>('lead');
  // Moving a card to another column recreates it, which would lose the keyboard focus.
  const [movedId, setMovedId] = useState<string | null>(null);
  const board = useContacts(
    { search: '', tag: null, staleDays: null, followUpDue: null, pipelineTrack: track },
    PAGE_SIZE,
  );

  // A stage is only useful with everyone in it, so load every page.
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = board;
  const canLoadMore = hasNextPage && !isFetching && !isFetchNextPageError;
  useEffect(() => {
    if (canLoadMore) void fetchNextPage();
  }, [canLoadMore, fetchNextPage]);

  // While another track loads, `data` is still that of the previous one.
  const contacts = (board.isPlaceholderData ? [] : (board.data?.pages ?? [])).flatMap(
    (page) => page.items,
  );
  const isLoading = !board.isError && (!board.data || board.isPlaceholderData);

  return (
    <>
      <div role="group" aria-label="Pipeline" className="flex flex-wrap gap-2">
        {PIPELINE_TRACKS.map((option) => (
          <Pill
            key={option}
            active={option === track}
            onClick={() => {
              setTrack(option);
              setMovedId(null);
            }}
          >
            {PIPELINE_TRACK_LABELS[option]}
          </Pill>
        ))}
      </div>
      <div className="mt-4">
        {board.isError && (
          <div className="mb-4">
            <ErrorState
              title="Couldn't load everyone in this pipeline"
              error={board.error}
              onRetry={() => void (isFetchNextPageError ? fetchNextPage() : board.refetch())}
            />
          </div>
        )}
        {isLoading ? (
          <Skeleton label="Loading pipeline" rows={3} rowClass="h-28" />
        ) : (
          <>
            {contacts.length === 0 && !board.isError && (
              <p className="mb-4 text-sm text-muted">
                Nobody is in this pipeline yet. Edit a contact and choose a pipeline to add them.
              </p>
            )}
            <div className="-mx-1 flex flex-col gap-3 p-1 sm:flex-row sm:overflow-x-auto">
              {stagesOf(track).map((stage) => {
                // Checks the track too: `pitched` is a stage of two of them.
                const here = contacts.filter(
                  (contact) => contact.pipelineTrack === track && contact.pipelineStage === stage,
                );
                return (
                  <section
                    key={stage}
                    aria-label={PIPELINE_STAGE_LABELS[stage]}
                    className="sm:min-w-48 sm:flex-1"
                  >
                    <h2 className="flex justify-between border-b border-line pb-2 text-sm font-semibold">
                      {PIPELINE_STAGE_LABELS[stage]}
                      <span className="text-muted tabular-nums">{here.length}</span>
                    </h2>
                    {here.length > 0 && (
                      <ul className="mt-3 space-y-3">
                        {here.map((contact) => (
                          <li key={contact.id}>
                            <BoardCard
                              contact={contact}
                              hasJustMoved={contact.id === movedId}
                              onOpen={() => onOpenContact(contact.id)}
                              onMoved={() => setMovedId(contact.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}
