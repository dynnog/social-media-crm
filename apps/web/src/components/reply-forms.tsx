import {
  manualReplyUrl,
  type ConnectedAccount,
  type ContactSummary,
  type FeedPost,
} from '@social-crm/core';
import { useState, type Ref } from 'react';
import { ApiError } from '../lib/api-client';
import { isSocialUrl, openExternalOrSocialWebview, useIsDesktop } from '../lib/desktop-bridge';
import { PLATFORM_LABELS } from '../lib/labels';
import { createDraft, useRecordInteraction, type Draft, type useReply } from '../lib/queries';
import { Button, PRIMARY_BUTTON, TEXT_BUTTON } from './ui';

const TEXTAREA =
  'mt-2 block w-full resize-y rounded-lg border border-line bg-canvas p-3 text-base sm:text-sm';

function describeFailure(error: Error): string {
  // Our own API failed or did not answer. It knows from the key what was already posted.
  const isUnconfirmed =
    error instanceof ApiError && (error.code === 'UNREACHABLE' || error.code === 'INTERNAL');
  return isUnconfirmed
    ? "Couldn't confirm your reply. Send it again to check: it won't be posted twice."
    : `Your reply wasn't sent. ${error.message}`;
}

/** The platform never answered, so only the user can tell whether the reply is there. */
function UnknownOutcome({ post, onSendAgain }: { post: FeedPost; onSendAgain: () => void }) {
  const platform = PLATFORM_LABELS[post.platform];
  return (
    <div role="alert" className="mb-3 rounded-lg border border-danger p-3 text-sm">
      <p className="text-danger">
        It isn't clear whether {platform} posted your reply. Check the post first, so you don't
        reply twice.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <a
          href={post.externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          Check on {platform}
        </a>
        <Button onClick={onSendAgain}>It isn't there, send again</Button>
      </div>
    </div>
  );
}

export function InlineReply({
  post,
  account,
  draft,
  reply,
  boxRef,
  onDraftChange,
  onSendAgain,
}: {
  post: FeedPost;
  account: ConnectedAccount | undefined;
  draft: Draft;
  reply: ReturnType<typeof useReply>;
  boxRef: Ref<HTMLTextAreaElement>;
  onDraftChange: (draft: Draft) => void;
  onSendAgain: () => void;
}) {
  const { replyTo } = draft;
  const platform = PLATFORM_LABELS[post.platform];

  // Never send without showing who it will be from.
  if (!account) {
    return (
      <p className="text-sm text-muted">
        The {platform} account for this post is no longer connected, so you can't reply here.
      </p>
    );
  }

  const canSend = draft.text.trim() !== '' && !reply.isPending;
  const isUnknown = reply.error instanceof ApiError && reply.error.code === 'REPLY_OUTCOME_UNKNOWN';
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) reply.mutate(draft);
      }}
    >
      {isUnknown && <UnknownOutcome post={post} onSendAgain={onSendAgain} />}
      {reply.isError && !isUnknown && (
        <p role="alert" className="mb-3 rounded-lg border border-danger p-3 text-sm text-danger">
          {describeFailure(reply.error)}
        </p>
      )}
      {replyTo && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-own px-3 py-1.5 text-sm">
          <p id="reply-target" className="min-w-0 truncate">
            Replying to <strong>@{replyTo.authorHandle}</strong>
          </p>
          <button
            type="button"
            disabled={reply.isPending}
            onClick={() => onDraftChange(createDraft(draft.text))}
            aria-label="Cancel, and reply to the post instead"
            className={TEXT_BUTTON}
          >
            Cancel
          </button>
        </div>
      )}
      <label htmlFor="reply" className="text-sm">
        Replying as <strong>@{account.handle}</strong> on {platform}
      </label>
      <textarea
        id="reply"
        ref={boxRef}
        aria-describedby={replyTo ? 'reply-target' : undefined}
        rows={3}
        value={draft.text}
        // Read-only while sending, so nothing typed meanwhile is cleared on success.
        readOnly={reply.isPending}
        onChange={(event) => onDraftChange(createDraft(event.target.value, replyTo))}
        className={TEXTAREA}
      />
      <div className="mt-3 flex items-center justify-between gap-3">
        <p role="status" className="text-sm text-muted">
          {reply.isSuccess && 'Reply sent'}
        </p>
        <Button type="submit" variant="primary" disabled={!canSend}>
          {reply.isPending ? 'Sending…' : 'Send reply'}
        </Button>
      </div>
    </form>
  );
}

/** Replies made on the platform are invisible to this app, so the user has to say so. */
function MarkInteracted({ contact }: { contact: ContactSummary }) {
  const interaction = useRecordInteraction(contact.id);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-sm">
      <p role="status" className="text-muted">
        {interaction.isSuccess
          ? `Interaction with ${contact.displayName} logged.`
          : interaction.isError
            ? `Couldn't log it. ${interaction.error.message}`
            : `Did you reply to ${contact.displayName}?`}
      </p>
      {!interaction.isSuccess && (
        <Button disabled={interaction.isPending} onClick={() => interaction.mutate()}>
          Mark interacted
        </Button>
      )}
    </div>
  );
}

export function ManualReply({
  post,
  draft,
  onDraftChange,
}: {
  post: FeedPost;
  draft: string;
  onDraftChange: (text: string) => void;
}) {
  const [copyResult, setCopyResult] = useState('');
  const [hasOpenedPlatform, setHasOpenedPlatform] = useState(false);
  const platform = PLATFORM_LABELS[post.platform];
  const draftTravelsInLink = post.platform === 'x';
  const url = manualReplyUrl(post, draft);
  const opensInCompanion = useIsDesktop() && isSocialUrl(url);

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopyResult('Draft copied');
    } catch {
      setCopyResult("Couldn't copy. Select the text and copy it yourself.");
    }
  };

  return (
    <div>
      <p className="text-sm text-muted">
        {draftTravelsInLink
          ? 'X only accepts replies from apps when the author has mentioned or quoted you. You can write a draft here and finish it on X.'
          : `${platform} doesn't let apps reply to posts from accounts you watch. You can write a draft here, copy it and paste it on ${platform}.`}
      </p>
      <label htmlFor="draft" className="mt-3 block text-sm font-semibold">
        Draft (optional)
      </label>
      <textarea
        id="draft"
        rows={3}
        value={draft}
        onChange={(event) => {
          setCopyResult('');
          onDraftChange(event.target.value);
        }}
        className={TEXTAREA}
      />
      <p className="mt-2 text-xs text-muted">
        You'll reply as whichever account is signed in to {platform} in{' '}
        {opensInCompanion ? 'the companion window' : 'your browser'}.
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        <p role="status" className="mr-auto text-sm text-muted">
          {copyResult}
        </p>
        {!draftTravelsInLink && (
          <Button disabled={draft.trim() === ''} onClick={() => void copyDraft()}>
            Copy draft
          </Button>
        )}
        {opensInCompanion && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setHasOpenedPlatform(true)}
            className={TEXT_BUTTON}
          >
            Use my browser
          </a>
        )}
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            setHasOpenedPlatform(true);
            if (!opensInCompanion) return;
            event.preventDefault();
            void openExternalOrSocialWebview(url, platform);
          }}
          className={PRIMARY_BUTTON}
        >
          Open in {platform}
        </a>
      </div>
      {hasOpenedPlatform && post.contact && <MarkInteracted contact={post.contact} />}
    </div>
  );
}
