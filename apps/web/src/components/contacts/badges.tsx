import {
  WATCHLIST_PLATFORMS,
  WATCHLIST_TAG,
  type ContactSummary,
  type CrmContactHandle,
  type Platform,
} from '@social-crm/core';
import Link from 'next/link';
import { PLATFORM_LABELS, tagLabel } from '../../lib/labels';
import { PlatformIcon } from '../platform-icon';

const MAX_FEED_TAGS = 3;

export function TagBadge({ tag }: { tag: string }) {
  const isWatchlist = tag === WATCHLIST_TAG;
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${
        isWatchlist ? 'border-accent text-accent' : 'border-line text-muted'
      }`}
    >
      {isWatchlist && (
        <svg
          viewBox="0 0 24 24"
          className="size-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
          <circle cx="12" cy="12" r="2.8" />
        </svg>
      )}
      <span className="truncate">{tagLabel(tag)}</span>
    </span>
  );
}

export function HandleBadge({ platform, handle }: CrmContactHandle) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-sm">
      <PlatformIcon platform={platform} />
      <span className="sr-only">{PLATFORM_LABELS[platform]}</span>
      <span className="truncate">@{handle}</span>
    </span>
  );
}

/** What the watchlist tag does for a contact with these handles. */
export function WatchlistNote({ platforms }: { platforms: readonly Platform[] }) {
  const isRead = platforms.some((platform) =>
    WATCHLIST_PLATFORMS.some((readable) => readable === platform),
  );
  return (
    <p className="text-xs text-muted">
      {isRead
        ? 'Each sync adds their new Instagram, Threads and X posts to your Watchlist feed.'
        : 'Add an Instagram, Threads or X handle, so that sync has posts to read.'}
    </p>
  );
}

/** Marks a post's author as a contact, and leads there. */
export function ContactBadge({ contact }: { contact: ContactSummary }) {
  const tags = contact.tags.slice(0, MAX_FEED_TAGS);
  return (
    <Link
      href={`/contacts?contact=${contact.id}`}
      aria-label={[`Contact: ${contact.displayName}`, ...tags.map(tagLabel)].join(', ')}
      className="ml-auto inline-flex max-w-full flex-wrap items-center gap-1 text-xs font-semibold text-accent underline-offset-4 hover:underline"
    >
      Contact
      {tags.map((tag) => (
        <TagBadge key={tag} tag={tag} />
      ))}
    </Link>
  );
}
