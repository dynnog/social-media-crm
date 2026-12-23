import type { ConnectedAccount, FeedPost, UnifiedComment } from '@social-crm/core';
import { useEffect, useRef } from 'react';
import { formatTime, PLATFORM_LABELS } from '../lib/labels';
import { useComments, type Draft } from '../lib/queries';
import { PlatformIcon } from './platform-icon';
import { InlineReply, ManualReply } from './reply-forms';
import { Button, ErrorState, Skeleton } from './ui';

function Comment({
  comment,
  parent,
}: {
  comment: UnifiedComment;
  parent: UnifiedComment | undefined;
}) {
  return (
    <li
      className={`rounded-xl border p-3 ${comment.isOwn ? 'ml-6 border-accent bg-own' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-semibold">{comment.authorDisplayName}</span>
        <span className="text-muted">@{comment.authorHandle}</span>
        {comment.isOwn && <span className="font-semibold text-accent">You</span>}
        <time dateTime={comment.publishedAt} className="ml-auto text-xs text-muted">
          {formatTime(comment.publishedAt)}
        </time>
      </div>
      {parent && (
        <p className="mt-0.5 text-xs text-muted">
          Replying to {parent.isOwn ? 'you' : `@${parent.authorHandle}`}
        </p>
      )}
      <p className="mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap">{comment.body}</p>
    </li>
  );
}

function Thread({ post }: { post: FeedPost }) {
  const thread = useComments(post.id);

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

export function CommentDrawer({
  post,
  account,
  draft,
  onDraftChange,
  onClose,
}: {
  post: FeedPost;
  account: ConnectedAccount | undefined;
  draft: Draft;
  onDraftChange: (text: string) => void;
  onClose: () => void;
}) {
  // A modal <dialog> provides the focus trap, Escape to close and focus return.
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="drawer-title"
      onClose={onClose}
      onClick={(event) => {
        // The content fills the dialog, so a click on the element itself is on the backdrop.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="drawer m-0 ml-auto h-dvh max-h-none w-full max-w-md bg-surface text-ink"
    >
      <div className="flex h-full flex-col">
        <header className="border-b border-line p-4">
          <div className="flex items-center gap-2">
            <PlatformIcon platform={post.platform} />
            <h2 id="drawer-title" className="font-bold">
              Comments
            </h2>
            <Button className="ml-auto" onClick={() => dialog.current?.close()}>
              Close
            </Button>
          </div>
          <p className="mt-2 line-clamp-2 text-sm text-muted">
            <span className="font-semibold text-ink">{post.authorDisplayName}</span> {post.body}
          </p>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <Thread post={post} />
        </div>

        <footer className="border-t border-line p-4">
          {post.replyCapability === 'inline_api' ? (
            <InlineReply
              post={post}
              account={account}
              draft={draft}
              onDraftChange={onDraftChange}
            />
          ) : (
            <ManualReply post={post} draft={draft.text} onDraftChange={onDraftChange} />
          )}
        </footer>
      </div>
    </dialog>
  );
}
