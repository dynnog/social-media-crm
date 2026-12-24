import { WATCHLIST_TAG, type CrmContact } from '@social-crm/core';
import { useFeedSelection } from '../../lib/queries';
import { ErrorText } from '../ui';
import { WatchlistNote } from './badges';

/** Chooses whether sync reads the contact's posts. Applies at once. */
export function FeedToggle({ contact }: { contact: CrmContact }) {
  const selection = useFeedSelection();
  const isStored = contact.tags.includes(WATCHLIST_TAG);
  // What was just chosen, until the contact is loaded again.
  const isOn = selection.isPending ? selection.variables.includeIds.length > 0 : isStored;
  return (
    <div className="space-y-1">
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label={`Show in feed: ${contact.displayName}`}
        disabled={selection.isPending}
        onClick={() =>
          selection.mutate(
            isStored
              ? { includeIds: [], excludeIds: [contact.id] }
              : { includeIds: [contact.id], excludeIds: [] },
          )
        }
        className="relative z-1 inline-flex min-h-8 items-center gap-2 text-sm font-medium"
      >
        <span
          aria-hidden="true"
          className={`inline-flex h-5 w-9 items-center rounded-full border p-0.5 ${
            isOn ? 'justify-end border-accent bg-accent' : 'border-muted bg-surface'
          }`}
        >
          <span className={`size-3.5 rounded-full ${isOn ? 'bg-on-accent' : 'bg-muted'}`} />
        </span>
        Show in feed
      </button>
      {isOn && <WatchlistNote platforms={contact.handles.map(({ platform }) => platform)} />}
      {selection.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn't change it. <ErrorText error={selection.error} />
        </p>
      )}
    </div>
  );
}
