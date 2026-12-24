import {
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  type AiBriefing,
  type BriefingNote,
} from '@social-crm/core/client';
import type { ReactNode } from 'react';
import { openSocialDeepLink } from '../lib/deep-links';
import { formatCount, formatRelative, formatTime } from '../lib/labels';
import { PlatformLabel } from './platform-label';
import { Badge, Button, Card, Row, Txt } from './ui';

const PROVIDER_LABELS: Record<AiBriefing['provider'], string> = {
  mock: 'Mock AI',
  anthropic: 'Anthropic',
};

function Heading({ children }: { children: string }) {
  return (
    <Txt size="title" bold accessibilityRole="header" style={{ marginTop: 8 }}>
      {children}
    </Txt>
  );
}

function Note({ note, children }: { note: BriefingNote; children?: ReactNode }) {
  return (
    <Card>
      <Txt bold>{note.title}</Txt>
      <Txt>{note.detail}</Txt>
      {children}
    </Card>
  );
}

/** Words from the AI, next to the facts they are about. Those come from the database. */
export function BriefingCard({
  briefing,
  onOpenContact,
}: {
  briefing: AiBriefing;
  onOpenContact: (contactId: string) => void;
}) {
  const { content, context } = briefing;
  const { unanswered, followUps, performance, pipeline } = context;
  const people = [...followUps.due, ...context.stalled, ...context.outOfTouch];
  return (
    <>
      <Card>
        <Row>
          <Badge label={PROVIDER_LABELS[briefing.provider]} tone="accent" />
          <Txt size="small" tone="muted">
            {briefing.kind === 'scheduled_morning' ? 'Morning briefing, ' : ''}
            {formatTime(briefing.createdAt)}
          </Txt>
        </Row>
        <Txt selectable>{content.summary}</Txt>
        <Txt size="small" tone="muted">
          {context.lastSyncedAt
            ? `Based on data synced ${formatTime(context.lastSyncedAt)}.`
            : 'Your accounts had not been synced yet.'}
        </Txt>
      </Card>

      <Heading>Priority actions</Heading>
      <Txt tone="muted">
        {unanswered.commentCount === 0
          ? 'No comments were waiting for a reply.'
          : `Unanswered comments: ${unanswered.commentCount}, on ${unanswered.postCount} ${unanswered.postCount === 1 ? 'post' : 'posts'}.`}
      </Txt>
      {content.priorityActions.map((note) => {
        const comment = unanswered.comments.find(({ ref }) => ref === note.ref);
        return (
          <Note key={note.ref} note={note}>
            {comment && (
              <>
                <Txt tone="muted">“{comment.excerpt}”</Txt>
                <PlatformLabel platform={comment.platform} text={`@${comment.authorHandle}`} />
              </>
            )}
          </Note>
        );
      })}

      <Heading>Follow-ups and pipeline</Heading>
      {people.length === 0 && pipeline.length === 0 && (
        <Txt tone="muted">Nobody needed a nudge.</Txt>
      )}
      {followUps.dueCount > 0 && <Txt tone="muted">Follow-ups due: {followUps.dueCount}.</Txt>}
      {content.relationshipNudges.map((note) => {
        const person = people.find(({ ref }) => ref === note.ref);
        return (
          <Note key={note.ref} note={note}>
            {person && (
              <Button
                label={`Open ${person.contact.displayName}`}
                variant="text"
                onPress={() => onOpenContact(person.contact.id)}
              />
            )}
          </Note>
        );
      })}
      <Row>
        {pipeline.map(({ track, stage, count }) => (
          <Badge
            key={`${track}:${stage}`}
            label={`${PIPELINE_TRACK_LABELS[track]}: ${PIPELINE_STAGE_LABELS[stage]} ${count}`}
          />
        ))}
      </Row>

      <Heading>Performance</Heading>
      {performance.length === 0 && (
        <Txt tone="muted">There were no posts with numbers to compare yet.</Txt>
      )}
      {performance.map((item) => {
        const note = content.performanceHighlights.find(({ ref }) => ref === item.ref);
        const change = item.changePercent;
        return (
          <Card key={item.ref}>
            <Row style={{ justifyContent: 'space-between' }}>
              <PlatformLabel platform={item.platform} />
              {change !== null && (
                <Txt bold>
                  {change > 0 ? '+' : ''}
                  {change}%
                </Txt>
              )}
            </Row>
            <Txt size="small" tone="muted">
              Average engagement: {formatCount(item.recent.average)} (latest {item.recent.posts})
              {item.baseline &&
                `, ${formatCount(item.baseline.average)} (${item.baseline.posts} before)`}
            </Txt>
            {note && <Txt>{note.detail}</Txt>}
            <Txt size="small" tone="muted">
              Top post, {formatRelative(item.topPost.publishedAt)}:{' '}
              {item.topPost.excerpt || 'Post without text'} ({formatCount(item.topPost.engagement)}{' '}
              engagements)
            </Txt>
            <Button
              label="View top post"
              variant="text"
              onPress={() => void openSocialDeepLink(item.topPost.externalUrl)}
            />
          </Card>
        );
      })}
    </>
  );
}
