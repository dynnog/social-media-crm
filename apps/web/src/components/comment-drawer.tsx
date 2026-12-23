import type { ConnectedAccount, FeedPost, UnifiedComment } from '@social-crm/core';
import { useState } from 'react';
import { formatTime, PLATFORM_LABELS } from '../lib/labels';
import { createDraft, useComments, type Draft } from '../lib/queries';
import { PlatformIcon } from './platform-icon';
import { InlineReply, ManualReply } from './reply-forms';
import { Button, Drawer, ErrorState, Skeleton } from './ui';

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

function CommentDrawer({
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
  return (
    <Drawer
      title="Comments"
      icon={<PlatformIcon platform={post.platform} />}
      subtitle={
        <p className="mt-2 line-clamp-2 text-sm text-muted">
          <span className="font-semibold text-ink">{post.authorDisplayName}</span> {post.body}
        </p>
      }
      onClose={onClose}
    >
      {() => (
        <>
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
        </>
      )}
    </Drawer>
  );
}

/** Lets a page open a post's comments. Render `commentDrawer` anywhere in it. */
export function useCommentDrawer(accounts: ConnectedAccount[] | undefined) {
  const [post, setPost] = useState<FeedPost | null>(null);
  // Kept per post, so closing the drawer loses neither the text nor the key that stops
  // an interrupted reply from being posted twice.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [emptyDraft] = useState(() => createDraft(''));

  const commentDrawer = post && (
    <CommentDrawer
      key={post.id}
      post={post}
      account={accounts?.find((account) => account.id === post.connectedAccountId)}
      draft={drafts[post.id] ?? emptyDraft}
      onDraftChange={(text) =>
        setDrafts((current) => ({ ...current, [post.id]: createDraft(text) }))
      }
      onClose={() => setPost(null)}
    />
  );
  return { openComments: setPost, commentDrawer };
}
