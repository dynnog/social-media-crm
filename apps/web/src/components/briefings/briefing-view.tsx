import {
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  type AiBriefing,
  type BriefingNote,
} from '@social-crm/core';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatCount, formatRelative, formatTime, PLATFORM_LABELS } from '../../lib/labels';
import { PlatformIcon } from '../platform-icon';

const PROVIDER_LABELS: Record<AiBriefing['provider'], string> = {
  mock: 'Mock AI',
  anthropic: 'Anthropic',
};
const TEXT_LINK = 'text-sm font-semibold text-accent underline-offset-4 hover:underline';
const CARD = 'rounded-xl border border-line bg-surface p-4';

function Section({
  title,
  link,
  empty,
  children,
}: {
  title: string;
  link?: ReactNode;
  /** Shown instead of the children. */
  empty?: string | false;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mt-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="font-bold">{title}</h2>
        {link}
      </div>
      {empty ? <p className="text-sm text-muted">{empty}</p> : children}
    </section>
  );
}

function Note({ note, children }: { note: BriefingNote; children?: ReactNode }) {
  return (
    <li className={CARD}>
      <h3 className="text-sm font-semibold break-words">{note.title}</h3>
      <p className="mt-1 text-sm leading-relaxed break-words">{note.detail}</p>
      {children}
    </li>
  );
}

/** Words from the AI, next to the facts they are about. Those come from the database. */
export function BriefingView({ briefing }: { briefing: AiBriefing }) {
  const { content, context } = briefing;
  const { unanswered, followUps, performance, pipeline } = context;
  const people = [...followUps.due, ...context.stalled, ...context.outOfTouch];
  return (
    <article aria-label="Briefing">
      <div className={CARD}>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="rounded-full border border-accent px-2 py-0.5 font-semibold text-accent">
            {PROVIDER_LABELS[briefing.provider]}
          </span>
          {briefing.kind === 'scheduled_morning' && <span>Morning briefing</span>}
          <time dateTime={briefing.createdAt}>{formatTime(briefing.createdAt)}</time>
        </div>
        <h2 className="sr-only">Summary</h2>
        <p className="mt-3 leading-relaxed break-words whitespace-pre-wrap">{content.summary}</p>
        <p className="mt-3 text-xs text-muted">
          {context.lastSyncedAt
            ? `Based on data synced ${formatTime(context.lastSyncedAt)}.`
            : 'Your accounts had not been synced yet.'}
        </p>
      </div>

      <Section
        title="Priority actions"
        link={
          unanswered.commentCount > 0 && (
            <Link href="/?needsReply=true" className={TEXT_LINK}>
              Open Needs reply
            </Link>
          )
        }
        empty={unanswered.commentCount === 0 && 'No comments were waiting for a reply.'}
      >
        <p className="mb-3 text-sm text-muted">
          Unanswered comments: {unanswered.commentCount}, on {unanswered.postCount}{' '}
          {unanswered.postCount === 1 ? 'post' : 'posts'}.
        </p>
        <ul className="space-y-3">
          {content.priorityActions.map((note) => {
            const comment = unanswered.comments.find(({ ref }) => ref === note.ref);
            return (
              <Note key={note.ref} note={note}>
                {comment && (
                  <blockquote className="mt-3 border-l-2 border-line pl-3 text-sm text-muted">
                    <p className="break-words">{comment.excerpt}</p>
                    <footer className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
                      <PlatformIcon platform={comment.platform} />
                      <span className="sr-only">{PLATFORM_LABELS[comment.platform]}</span>@
                      {comment.authorHandle}
                      {comment.contact && (
                        <Link
                          href={`/contacts?contact=${comment.contact.id}`}
                          className="font-semibold text-accent underline-offset-4 hover:underline"
                        >
                          {comment.contact.displayName}
                        </Link>
                      )}
                    </footer>
                  </blockquote>
                )}
              </Note>
            );
          })}
        </ul>
      </Section>

      <Section
        title="Follow-ups and pipeline"
        link={
          <Link href="/contacts" className={TEXT_LINK}>
            Open contacts
          </Link>
        }
        empty={people.length === 0 && pipeline.length === 0 && 'Nobody needed a nudge.'}
      >
        {followUps.dueCount > 0 && (
          <p className="mb-3 text-sm text-muted">Follow-ups due: {followUps.dueCount}.</p>
        )}
        <ul className="space-y-3">
          {content.relationshipNudges.map((note) => {
            const person = people.find(({ ref }) => ref === note.ref);
            return (
              <Note key={note.ref} note={note}>
                {person && (
                  <Link
                    href={`/contacts?contact=${person.contact.id}`}
                    className={`${TEXT_LINK} mt-2 inline-block`}
                  >
                    Open {person.contact.displayName}
                  </Link>
                )}
              </Note>
            );
          })}
        </ul>
        {pipeline.length > 0 && (
          <ul aria-label="Pipeline" className="mt-3 flex flex-wrap gap-2">
            {pipeline.map(({ track, stage, count }) => (
              <li
                key={`${track}:${stage}`}
                className="rounded-full border border-line bg-surface px-3 py-1 text-xs"
              >
                {PIPELINE_TRACK_LABELS[track]}: {PIPELINE_STAGE_LABELS[stage]}{' '}
                <strong className="tabular-nums">{count}</strong>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Performance"
        empty={performance.length === 0 && 'There were no posts with numbers to compare yet.'}
      >
        <ul className="grid gap-3 sm:grid-cols-2">
          {performance.map((item) => {
            const note = content.performanceHighlights.find(({ ref }) => ref === item.ref);
            const change = item.changePercent;
            return (
              <li key={item.ref} className={CARD}>
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <PlatformIcon platform={item.platform} />
                  {PLATFORM_LABELS[item.platform]}
                  {change !== null && (
                    <span className="ml-auto tabular-nums">
                      {change > 0 ? '+' : ''}
                      {change}%
                    </span>
                  )}
                </h3>
                <p className="mt-2 text-xs text-muted">
                  Average engagement: {formatCount(item.recent.average)} (latest {item.recent.posts})
                  {item.baseline &&
                    `, ${formatCount(item.baseline.average)} (${item.baseline.posts} before)`}
                </p>
                {note && <p className="mt-2 text-sm leading-relaxed break-words">{note.detail}</p>}
                <p className="mt-3 text-xs text-muted">
                  Top post, {formatRelative(item.topPost.publishedAt)}:{' '}
                  <a
                    href={item.topPost.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-words underline underline-offset-4 hover:text-ink"
                  >
                    {item.topPost.excerpt || 'Post without text'}
                  </a>{' '}
                  ({formatCount(item.topPost.engagement)} engagements
                  {item.topPost.views !== null && `, ${formatCount(item.topPost.views)} views`})
                </p>
              </li>
            );
          })}
        </ul>
      </Section>
    </article>
  );
}
