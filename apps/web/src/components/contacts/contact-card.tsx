import { WATCHLIST_TAG, type CrmContact } from '@social-crm/core';
import { describeInteraction } from '../../lib/labels';
import { FollowUpBadge, HandleBadge, StageBadge, TagBadge, WatchlistNote } from './badges';

export function ContactCard({ contact, onOpen }: { contact: CrmContact; onOpen: () => void }) {
  return (
    <article
      aria-label={contact.displayName}
      className="relative space-y-2 rounded-xl border border-line bg-surface p-4 focus-within:border-accent hover:border-accent"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="min-w-0 font-semibold break-words">
          {/* Stretched over the card, so that all of it can be clicked. */}
          <button
            type="button"
            onClick={onOpen}
            className="text-left after:absolute after:inset-0 after:rounded-xl"
          >
            {contact.displayName}
          </button>
        </h2>
        <p className="text-xs text-muted">{describeInteraction(contact.lastInteractionAt)}</p>
      </div>
      <div className="flex flex-wrap gap-1.5 empty:hidden">
        <StageBadge {...contact} />
        <FollowUpBadge contact={contact} />
      </div>
      {contact.handles.length > 0 && (
        <ul aria-label="Handles" className="flex flex-wrap gap-x-4 gap-y-1">
          {contact.handles.map((handle) => (
            <li key={`${handle.platform}:${handle.handle}`} className="max-w-full">
              <HandleBadge {...handle} />
            </li>
          ))}
        </ul>
      )}
      {contact.notes && (
        <p className="line-clamp-2 text-sm break-words text-muted">{contact.notes}</p>
      )}
      {contact.tags.length > 0 && (
        <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
          {contact.tags.map((tag) => (
            <li key={tag} className="max-w-full">
              <TagBadge tag={tag} />
            </li>
          ))}
        </ul>
      )}
      {contact.tags.includes(WATCHLIST_TAG) && (
        <WatchlistNote platforms={contact.handles.map(({ platform }) => platform)} />
      )}
    </article>
  );
}
