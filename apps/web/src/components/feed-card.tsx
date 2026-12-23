import { UNKNOWN_HANDLE, type ConnectedAccount, type FeedPost } from '@social-crm/core';
import {
  formatCount,
  formatTime,
  MEDIA_LABELS,
  PLATFORM_LABELS,
  SOURCE_BADGES,
} from '../lib/labels';
import Link from 'next/link';
import { ContactBadge } from './contacts/badges';
import { NeedsReply } from './needs-reply';
import { PlatformIcon } from './platform-icon';
import { TEXT_BUTTON } from './ui';

export function FeedCard({
  post,
  account,
  onOpenComments,
  onSaveAuthor,
}: {
  post: FeedPost;
  account: ConnectedAccount | undefined;
  onOpenComments: () => void;
  onSaveAuthor: () => void;
}) {
  const platform = PLATFORM_LABELS[post.platform];
  const metrics = (['likes', 'shares', 'views'] as const).flatMap((name) => {
    const value = post.metrics?.[name] ?? null;
    return value === null ? [] : [`${formatCount(value)} ${name}`];
  });

  const canSaveAuthor =
    !post.contact && post.feedSourceType !== 'owned' && post.authorHandle !== UNKNOWN_HANDLE;

  return (
    <article
      aria-label={`${platform} post by ${post.authorDisplayName}`}
      className="rounded-xl border border-line bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <PlatformIcon platform={post.platform} />
        <span className="font-semibold text-ink">{platform}</span>
        {account && <span>@{account.handle}</span>}
        <span className="ml-auto rounded-full border border-line px-2 py-0.5 font-medium">
          {SOURCE_BADGES[post.feedSourceType]}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-x-2">
        <h2 className="font-semibold">{post.authorDisplayName}</h2>
        <span className="text-sm text-muted">@{post.authorHandle}</span>
        <time dateTime={post.publishedAt} className="text-sm text-muted">
          {formatTime(post.publishedAt)}
        </time>
        {post.contact && <ContactBadge contact={post.contact} />}
        {canSaveAuthor && (
          <button
            type="button"
            onClick={onSaveAuthor}
            aria-label={`Save to CRM: ${post.authorDisplayName}`}
            className={`${TEXT_BUTTON} ml-auto`}
          >
            Save to CRM
          </button>
        )}
      </div>

      {post.title && <p className="mt-2 font-medium">{post.title}</p>}
      <p className="mt-2 leading-relaxed break-words whitespace-pre-wrap">{post.body}</p>
      {post.unansweredCount > 0 && <NeedsReply postId={post.id} count={post.unansweredCount} />}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
        <button
          type="button"
          onClick={onOpenComments}
          aria-label={`Open comments, ${post.commentCount}`}
          className="-ml-1 inline-flex min-h-10 items-center gap-2 rounded-lg border border-line px-3 font-semibold text-ink hover:border-accent"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4 text-accent"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 5h16v11h-8l-4.5 4v-4H4z" />
          </svg>
          <span className="tabular-nums">{formatCount(post.commentCount)}</span>
        </button>
        <span>{MEDIA_LABELS[post.mediaType]}</span>
        {metrics.map((metric) => (
          <span key={metric} className="tabular-nums">
            {metric}
          </span>
        ))}
        <span className="ml-auto flex flex-wrap gap-x-4">
          {post.feedSourceType === 'owned' && (
            <Link
              href={`/briefings?repurpose=${post.id}`}
              className="underline underline-offset-4 hover:text-ink"
            >
              Repurpose
            </Link>
          )}
          <a
            href={post.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4 hover:text-ink"
          >
            View on {platform}
          </a>
        </span>
      </div>
    </article>
  );
}
