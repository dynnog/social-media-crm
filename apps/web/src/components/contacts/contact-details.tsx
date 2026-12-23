import {
  PIPELINE_TRACK_LABELS,
  WATCHLIST_TAG,
  type ContactDetail,
  type FeedPost,
} from '@social-crm/core';
import Link from 'next/link';
import { useState } from 'react';
import { describeInteraction, formatTime, PLATFORM_LABELS } from '../../lib/labels';
import { useCompleteFollowUp, useDeleteContact, useRecordInteraction } from '../../lib/queries';
import { PlatformIcon } from '../platform-icon';
import { Button } from '../ui';
import { FollowUpBadge, HandleBadge, TagBadge, WatchlistNote } from './badges';
import { StageSelect } from './stage-select';

const HEADING = 'text-sm font-semibold';

function LastInteraction({ contact }: { contact: ContactDetail }) {
  const interaction = useRecordInteraction(contact.id);
  return (
    <section className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">{describeInteraction(contact.lastInteractionAt)}</p>
        <Button disabled={interaction.isPending} onClick={() => interaction.mutate()}>
          Log interaction
        </Button>
      </div>
      <p role="status" className="mt-1 text-sm text-muted empty:hidden">
        {interaction.isSuccess && 'Interaction logged.'}
        {interaction.isError && `Couldn't log it. ${interaction.error.message}`}
      </p>
    </section>
  );
}

function FollowUpReminder({ contact }: { contact: ContactDetail }) {
  const complete = useCompleteFollowUp(contact.id);
  if (!contact.nextFollowUpAt) {
    return complete.isSuccess ? (
      <p role="status" className="text-sm text-muted">
        Follow-up completed.
      </p>
    ) : null;
  }
  return (
    <section aria-label="Follow-up" className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <FollowUpBadge contact={contact} />
        <time dateTime={contact.nextFollowUpAt} className="text-sm text-muted">
          {formatTime(contact.nextFollowUpAt)}
        </time>
      </div>
      {contact.nextFollowUpNote && (
        <p className="mt-2 text-sm break-words whitespace-pre-wrap">{contact.nextFollowUpNote}</p>
      )}
      {complete.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't complete it. {complete.error.message}
        </p>
      )}
      <Button
        variant="primary"
        className="mt-3"
        disabled={complete.isPending}
        onClick={() => complete.mutate()}
      >
        Complete follow-up
      </Button>
    </section>
  );
}

function RecentPosts({
  contact,
  onOpenPost,
}: {
  contact: ContactDetail;
  onOpenPost: (post: FeedPost) => void;
}) {
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className={HEADING}>Recent posts</h3>
        {contact.recentPosts.length > 0 && (
          <Link
            href={`/?contact=${contact.id}`}
            className="text-sm font-semibold text-accent underline-offset-4 hover:underline"
          >
            View in feed
          </Link>
        )}
      </div>
      {contact.recentPosts.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None of their posts are in your feed yet.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {contact.recentPosts.map((post) => (
            <li key={post.id}>
              <button
                type="button"
                onClick={() => onOpenPost(post)}
                className="block w-full rounded-xl border border-line p-3 text-left text-sm hover:border-accent"
              >
                <span className="flex items-center gap-2 text-xs text-muted">
                  <PlatformIcon platform={post.platform} />
                  {PLATFORM_LABELS[post.platform]}
                  <time dateTime={post.publishedAt} className="ml-auto">
                    {formatTime(post.publishedAt)}
                  </time>
                </span>
                <span className="mt-1 line-clamp-2 break-words">{post.body || '(no text)'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ContactActions({
  contact,
  onEdit,
  onDeleted,
}: {
  contact: ContactDetail;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  const remove = useDeleteContact(contact.id, onDeleted);

  if (!isConfirming) {
    return (
      <div className="flex justify-between gap-3">
        <Button variant="danger" onClick={() => setIsConfirming(true)}>
          Delete
        </Button>
        <Button variant="primary" onClick={onEdit}>
          Edit
        </Button>
      </div>
    );
  }
  return (
    <div role="group" aria-label="Confirm deletion">
      <p className="text-sm">
        Delete <strong>{contact.displayName}</strong>, with their notes, tags and handles? This
        can't be undone. Their posts stay in your feed.
      </p>
      {remove.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't delete the contact. {remove.error.message}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-3">
        <Button autoFocus onClick={() => setIsConfirming(false)}>
          Keep contact
        </Button>
        <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          Delete contact
        </Button>
      </div>
    </div>
  );
}

export function ContactDetails({
  contact,
  onOpenPost,
  onEdit,
  onDeleted,
}: {
  contact: ContactDetail;
  onOpenPost: (post: FeedPost) => void;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  return (
    <>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        <FollowUpReminder contact={contact} />
        <LastInteraction contact={contact} />
        {contact.pipelineTrack && (
          <section>
            <h3 className={HEADING}>{PIPELINE_TRACK_LABELS[contact.pipelineTrack]}</h3>
            <div className="mt-2">
              <StageSelect contact={contact} />
            </div>
          </section>
        )}
        <section>
          <h3 className={HEADING}>Handles</h3>
          {contact.handles.length === 0 ? (
            <p className="mt-2 text-sm text-muted">
              No handles yet. Add one to link this contact to their posts.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {contact.handles.map((handle) => (
                <li key={`${handle.platform}:${handle.handle}`}>
                  <HandleBadge {...handle} />
                </li>
              ))}
            </ul>
          )}
        </section>
        {contact.tags.length > 0 && (
          <section className="space-y-2">
            <h3 className={HEADING}>Tags</h3>
            <div className="flex flex-wrap gap-1.5">
              {contact.tags.map((tag) => (
                <TagBadge key={tag} tag={tag} />
              ))}
            </div>
            {contact.tags.includes(WATCHLIST_TAG) && (
              <WatchlistNote platforms={contact.handles.map(({ platform }) => platform)} />
            )}
          </section>
        )}
        <section>
          <h3 className={HEADING}>Private notes</h3>
          <p
            className={`mt-2 text-sm leading-relaxed break-words whitespace-pre-wrap ${contact.notes ? '' : 'text-muted'}`}
          >
            {contact.notes || 'No notes yet.'}
          </p>
        </section>
        <RecentPosts contact={contact} onOpenPost={onOpenPost} />
      </div>
      <footer className="border-t border-line p-4">
        <ContactActions contact={contact} onEdit={onEdit} onDeleted={onDeleted} />
      </footer>
    </>
  );
}
