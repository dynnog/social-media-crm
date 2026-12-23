import {
  linkedInProfileUrl,
  WATCHLIST_PLATFORMS,
  WATCHLIST_TAG,
  type ContactSummary,
  type CrmContact,
  type CrmContactHandle,
  type PipelinePosition,
  type Platform,
} from '@social-crm/core';
import Link from 'next/link';
import {
  formatRelative,
  isFollowUpDue,
  PLATFORM_LABELS,
  stageLabel,
  tagLabel,
} from '../../lib/labels';
import { PlatformIcon } from '../platform-icon';
import { SocialLink } from '../social-link';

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

export function HandleBadge({
  platform,
  handle,
  isLink = true,
}: CrmContactHandle & {
  /** Turn off inside something that is clicked itself. */
  isLink?: boolean;
}) {
  const isLinkedIn = platform === 'linkedin';
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-sm">
      <PlatformIcon platform={platform} />
      <span className="sr-only">{PLATFORM_LABELS[platform]}</span>
      {isLinkedIn && isLink ? (
        <SocialLink
          url={linkedInProfileUrl(handle)}
          title="LinkedIn"
          // Above the button that covers a contact's card.
          className="relative z-1 truncate text-accent underline-offset-4 hover:underline"
        >
          {handle}
        </SocialLink>
      ) : (
        <span className="truncate">{isLinkedIn ? handle : `@${handle}`}</span>
      )}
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
        : 'Feed sync pulls public Instagram Business/Creator, Threads and X posts. Add one of those handles.'}
    </p>
  );
}

/** For contacts in a pipeline. Anywhere but on the board, the track gives the stage its meaning. */
export function StageBadge({ pipelineTrack, pipelineStage }: PipelinePosition) {
  const label = stageLabel({ pipelineTrack, pipelineStage });
  return (
    label && (
      <span className="inline-flex max-w-full rounded-full bg-own px-2 py-0.5 text-xs font-medium text-ink">
        <span className="truncate">{label}</span>
      </span>
    )
  );
}

export function FollowUpBadge({ contact }: { contact: Pick<CrmContact, 'nextFollowUpAt'> }) {
  if (!contact.nextFollowUpAt) return null;
  const isDue = isFollowUpDue(contact);
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${
        isDue ? 'border-danger text-danger' : 'border-line text-muted'
      }`}
    >
      {isDue ? 'Follow-up due' : `Follow up ${formatRelative(contact.nextFollowUpAt)}`}
    </span>
  );
}

const CONTACT_BADGE =
  'inline-flex max-w-full flex-wrap items-center gap-1 text-xs font-semibold text-accent underline-offset-4 hover:underline';

const badgeTags = (contact: ContactSummary) => contact.tags.slice(0, MAX_FEED_TAGS);

const badgeLabel = (contact: ContactSummary): string =>
  [`Contact: ${contact.displayName}`, stageLabel(contact), ...badgeTags(contact).map(tagLabel)]
    .filter(Boolean)
    .join(', ');

function BadgeContent({ contact }: { contact: ContactSummary }) {
  return (
    <>
      Contact
      <StageBadge {...contact} />
      {badgeTags(contact).map((tag) => (
        <TagBadge key={tag} tag={tag} />
      ))}
    </>
  );
}

/** Marks a post's author as a contact, and leads there. */
export function ContactBadge({ contact }: { contact: ContactSummary }) {
  return (
    <Link
      href={`/contacts?contact=${contact.id}`}
      aria-label={badgeLabel(contact)}
      className={`ml-auto ${CONTACT_BADGE}`}
    >
      <BadgeContent contact={contact} />
    </Link>
  );
}

/** The same, for where following a link would lose the user's place. */
export function ContactBadgeButton({
  contact,
  onOpen,
}: {
  contact: ContactSummary;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={badgeLabel(contact)}
      className={CONTACT_BADGE}
    >
      <BadgeContent contact={contact} />
    </button>
  );
}
