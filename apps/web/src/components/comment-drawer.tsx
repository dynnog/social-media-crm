import {
  UNKNOWN_HANDLE,
  type ConnectedAccount,
  type FeedPost,
  type ThreadComment,
} from '@social-crm/core';
import { useRef, useState } from 'react';
import { formatTime, PLATFORM_LABELS } from '../lib/labels';
import { createDraft, useComments, useReply, type Draft } from '../lib/queries';
import { ContactBadgeButton } from './contacts/badges';
import { contactFrom, ContactDrawer, NewContactDrawer } from './contacts/contact-drawer';
import { NeedsReply } from './needs-reply';
import { PlatformIcon } from './platform-icon';
import { InlineReply, ManualReply } from './reply-forms';
import { Button, Drawer, ErrorState, Skeleton, TEXT_BUTTON } from './ui';

interface CommentActions {
  /** Left out where replies cannot be sent from here. */
  onReply?: ((comment: ThreadComment) => void) | undefined;
  onSaveAuthor: (comment: ThreadComment) => void;
  onOpenContact: (contactId: string) => void;
}

function Comment({
  comment,
  parent,
  onReply,
  onSaveAuthor,
  onOpenContact,
}: CommentActions & {
  comment: ThreadComment;
  parent: ThreadComment | undefined;
}) {
  const { contact, isOwn } = comment;
  const canSaveAuthor = !isOwn && !contact && comment.authorHandle !== UNKNOWN_HANDLE;
  return (
    <li
      className={`rounded-xl border p-3 ${isOwn ? 'ml-6 border-accent bg-own' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-semibold">{comment.authorDisplayName}</span>
        <span className="text-muted">@{comment.authorHandle}</span>
        {isOwn && <span className="font-semibold text-accent">You</span>}
        <time dateTime={comment.publishedAt} className="ml-auto text-xs text-muted">
          {formatTime(comment.publishedAt)}
        </time>
        {!isOwn && contact && (
          <ContactBadgeButton contact={contact} onOpen={() => onOpenContact(contact.id)} />
        )}
      </div>
      {parent && (
        <p className="mt-0.5 text-xs text-muted">
          Replying to {parent.isOwn ? 'you' : `@${parent.authorHandle}`}
        </p>
      )}
      <p className="mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap">{comment.body}</p>
      {!isOwn && (
        <div className="mt-2 flex gap-4 empty:hidden">
          {onReply && (
            <button
              type="button"
              onClick={() => onReply(comment)}
              aria-label={`Reply to ${comment.authorDisplayName}`}
              className={TEXT_BUTTON}
            >
              Reply
            </button>
          )}
          {canSaveAuthor && (
            <button
              type="button"
              onClick={() => onSaveAuthor(comment)}
              aria-label={`Save to CRM: ${comment.authorDisplayName}`}
              className={TEXT_BUTTON}
            >
              + Save
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Thread({
  post,
  thread,
  ...actions
}: CommentActions & { post: FeedPost; thread: ReturnType<typeof useComments> }) {
  if (!thread.data) {
    return thread.isError ? (
      <ErrorState
        title="Couldn't load comments"
        error={thread.error}
        onRetry={() => void thread.refetch()}
      />
    ) : (
      <Skeleton label="Loading comments" rows={3} rowClass="h-20" />
    );
  }

  const comments = thread.data.pages.flatMap((page) => page.items);
  if (comments.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted">
        {post.replyCapability === 'deep_link_only' && post.platform !== 'x'
          ? `${PLATFORM_LABELS[post.platform]} doesn't share the comments on posts from accounts you watch.`
          : 'No comments yet.'}
      </p>
    );
  }

  return (
    <>
      <ol aria-label="Comments" className="space-y-2">
        {comments.map((comment) => (
          <Comment
            key={comment.id}
            comment={comment}
            parent={comments.find((other) => other.id === comment.parentCommentId)}
            {...actions}
          />
        ))}
      </ol>
      {thread.hasNextPage && (
        <Button
          className="mt-3 w-full"
          disabled={thread.isFetchingNextPage}
          onClick={() => void thread.fetchNextPage()}
        >
          {thread.isFetchNextPageError ? "Couldn't load more. Try again" : 'Show more comments'}
        </Button>
      )}
    </>
  );
}

function CommentDrawer({
  post,
  account,
  draft,
  onDraftChange,
  onSaveAuthor,
  onOpenContact,
  onClose,
}: Omit<CommentActions, 'onReply'> & {
  post: FeedPost;
  account: ConnectedAccount | undefined;
  draft: Draft;
  onDraftChange: (draft: Draft) => void;
  onClose: () => void;
}) {
  const thread = useComments(post.id);
  const reply = useReply(post, () => onDraftChange(createDraft('')));
  const replyBox = useRef<HTMLTextAreaElement>(null);
  const canReply = post.replyCapability === 'inline_api' && account !== undefined;
  const unansweredCount = thread.data?.pages.at(-1)?.unansweredCount ?? 0;

  const changeDraft = (next: Draft) => {
    // What it says about the last reply does not apply to this one.
    if (!reply.isIdle) reply.reset();
    onDraftChange(next);
  };
  const replyTo = (comment: ThreadComment) => {
    // The draft is cleared once the reply that is being sent is out.
    if (reply.isPending) return;
    changeDraft(createDraft(draft.text, comment));
    replyBox.current?.focus();
  };

  return (
    <Drawer
      title="Comments"
      icon={<PlatformIcon platform={post.platform} />}
      subtitle={
        <>
          <p className="mt-2 line-clamp-2 text-sm text-muted">
            <span className="font-semibold text-ink">{post.authorDisplayName}</span> {post.body}
          </p>
          {unansweredCount > 0 && <NeedsReply postId={post.id} count={unansweredCount} />}
        </>
      }
      onClose={onClose}
    >
      {() => (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <Thread
              post={post}
              thread={thread}
              onReply={canReply ? replyTo : undefined}
              onSaveAuthor={onSaveAuthor}
              onOpenContact={onOpenContact}
            />
          </div>
          <footer className="border-t border-line p-4">
            {post.replyCapability === 'inline_api' ? (
              <InlineReply
                post={post}
                account={account}
                draft={draft}
                reply={reply}
                boxRef={replyBox}
                onDraftChange={changeDraft}
                onSendAgain={() => {
                  // A new key makes it a new reply, which is what the user has just confirmed.
                  const again = createDraft(draft.text, draft.replyTo);
                  onDraftChange(again);
                  reply.mutate(again);
                }}
              />
            ) : (
              <ManualReply
                post={post}
                draft={draft.text}
                onDraftChange={(text) => onDraftChange(createDraft(text))}
              />
            )}
          </footer>
        </>
      )}
    </Drawer>
  );
}

/**
 * Lets a page open a post's comments, and from there the contacts who wrote them. Render
 * `commentDrawer` anywhere in it.
 */
export function useCommentDrawer(accounts: ConnectedAccount[] | undefined) {
  const [post, setPost] = useState<FeedPost | null>(null);
  // Kept per post, so closing the drawer loses neither the text nor the key that stops
  // an interrupted reply from being posted twice.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [emptyDraft] = useState(() => createDraft(''));
  const [authorToSave, setAuthorToSave] = useState<ThreadComment | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);

  // The contact drawers open on top, so that closing them leads back to the comments.
  const commentDrawer = (
    <>
      {post && (
        <CommentDrawer
          key={post.id}
          post={post}
          account={accounts?.find((account) => account.id === post.connectedAccountId)}
          draft={drafts[post.id] ?? emptyDraft}
          onDraftChange={(draft) => setDrafts((current) => ({ ...current, [post.id]: draft }))}
          onSaveAuthor={setAuthorToSave}
          onOpenContact={setContactId}
          onClose={() => setPost(null)}
        />
      )}
      {authorToSave && (
        <NewContactDrawer initial={contactFrom(authorToSave)} onClose={() => setAuthorToSave(null)} />
      )}
      {contactId && (
        <ContactDrawer
          key={contactId}
          contactId={contactId}
          onOpenPost={(next) => {
            setContactId(null);
            setPost(next);
          }}
          onClose={() => setContactId(null)}
        />
      )}
    </>
  );
  return { openComments: setPost, commentDrawer };
}
