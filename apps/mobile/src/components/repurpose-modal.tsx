import {
  countCharacters,
  describeDraftsLeft,
  MAX_SOURCE_CHARACTERS,
  PLATFORM_LABELS,
  POST_LIMITS,
  REPURPOSE_TARGETS,
  SOURCE_PLATFORMS,
  type RepurposeDraft,
  type RepurposeTarget,
  type SourcePlatform,
} from '@social-crm/core/client';
import { useState } from 'react';
import { useOwnPosts, useRepurpose, useUsage } from '../lib/queries';
import { useCopy } from './deep-link-reply';
import { PlatformLabel } from './platform-label';
import { Sheet } from './sheet';
import { Button, Card, Field, Notice, Pill, Row, Select, Txt } from './ui';

function DraftEditor({ draft }: { draft: RepurposeDraft }) {
  const [text, setText] = useState(draft.text);
  const { status, copy, clearStatus } = useCopy();
  const { platform } = draft;
  const name = PLATFORM_LABELS[platform];
  const count = countCharacters(platform, text);
  const isTooLong = count > POST_LIMITS[platform];
  return (
    <Card>
      <PlatformLabel platform={platform} text={`${name} draft`} />
      <Field
        label={`${name} draft`}
        multiline
        isInvalid={isTooLong}
        value={text}
        onChangeText={(next) => {
          setText(next);
          clearStatus();
        }}
      />
      <Txt size="small" tone={isTooLong ? 'danger' : 'muted'}>
        {count} / {POST_LIMITS[platform]}
        {isTooLong && ', too long to post'}
      </Txt>
      {status !== '' && (
        <Txt size="small" tone="muted" accessibilityLiveRegion="polite">
          {status}
        </Txt>
      )}
      <Button label="Copy draft" spokenLabel={`Copy ${name} draft`} onPress={() => void copy(text)} />
    </Card>
  );
}

const sourceLabel = (platform: SourcePlatform): string =>
  platform === 'other' ? 'Somewhere else' : PLATFORM_LABELS[platform];

/** Turns a post, or pasted text such as a video transcript, into drafts. Posts nothing. */
export function RepurposeModal({ onClose }: { onClose: () => void }) {
  const [usesPost, setUsesPost] = useState(true);
  const [postId, setPostId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [sourcePlatform, setSourcePlatform] = useState<SourcePlatform>('youtube');
  const [targets, setTargets] = useState<RepurposeTarget[]>([]);
  const [notes, setNotes] = useState('');
  const ownPosts = useOwnPosts();
  const repurpose = useRepurpose();
  const draftQuota = useUsage().data?.aiDrafts;

  const isTooLong = content.trim().length > MAX_SOURCE_CHARACTERS;
  const hasSource = usesPost
    ? postId !== null
    : title.trim() !== '' && content.trim() !== '' && !isTooLong;
  const isOverQuota = draftQuota !== undefined && targets.length > draftQuota.left;
  const canGenerate = hasSource && targets.length > 0 && !isOverQuota && !repurpose.isPending;
  const toggle = (platform: RepurposeTarget) =>
    setTargets(
      targets.includes(platform)
        ? targets.filter((other) => other !== platform)
        : [...targets, platform],
    );

  const generate = () =>
    repurpose.mutate({
      ...(usesPost
        ? { sourcePostId: postId ?? undefined }
        : { title, contentOrTranscript: content, sourcePlatform }),
      targetPlatforms: targets,
      ...(notes.trim() && { notes }),
    });

  return (
    <Sheet title="Repurpose studio" onClose={onClose}>
      <Txt tone="muted">Drafts are for you to edit and post yourself. Nothing is ever posted from here.</Txt>
      <Row>
        <Pill label="Use one of my posts" active={usesPost} onPress={() => setUsesPost(true)} />
        <Pill label="Paste text" active={!usesPost} onPress={() => setUsesPost(false)} />
      </Row>
      {usesPost ? (
        <>
          <Row>
            <Select
              label="Post"
              value={postId}
              options={(ownPosts.data?.items ?? []).map((post) => ({
                value: post.id,
                label: `${PLATFORM_LABELS[post.platform]}: ${(post.title ?? post.body).slice(0, 60) || '(no text)'}`,
              }))}
              onChange={setPostId}
            />
          </Row>
          {ownPosts.isError && (
            <Txt tone="danger">Couldn't load your posts. {ownPosts.error.message}</Txt>
          )}
        </>
      ) : (
        <>
          <Row>
            <Select
              label="From"
              value={sourcePlatform}
              options={SOURCE_PLATFORMS.map((value) => ({ value, label: sourceLabel(value) }))}
              onChange={setSourcePlatform}
            />
          </Row>
          <Field label="Title" placeholder="Title" maxLength={300} value={title} onChangeText={setTitle} />
          <Field
            label="Transcript or text"
            placeholder="Paste a transcript, a summary or any text"
            multiline
            isInvalid={isTooLong}
            value={content}
            onChangeText={setContent}
          />
          {isTooLong && (
            <Txt tone="danger">
              At most {MAX_SOURCE_CHARACTERS} characters. Shorten it, or paste a summary instead.
            </Txt>
          )}
        </>
      )}
      <Txt bold>Write drafts for</Txt>
      <Row>
        {REPURPOSE_TARGETS.map((platform) => (
          <Pill
            key={platform}
            label={PLATFORM_LABELS[platform]}
            spokenLabel={`Draft for ${PLATFORM_LABELS[platform]}`}
            active={targets.includes(platform)}
            onPress={() => toggle(platform)}
          />
        ))}
      </Row>
      <Field
        label="Notes"
        placeholder="Notes for the AI (optional)"
        maxLength={2_000}
        value={notes}
        onChangeText={setNotes}
      />
      {repurpose.isError && (
        <Notice>
          <Txt tone="danger">Couldn't write the drafts. {repurpose.error.message}</Txt>
        </Notice>
      )}
      {draftQuota && (
        <Txt size="small" tone={isOverQuota || draftQuota.left === 0 ? 'danger' : 'muted'}>
          {describeDraftsLeft(draftQuota)}
        </Txt>
      )}
      <Button
        label={repurpose.isPending ? 'Writing… This can take a minute or two' : 'Generate drafts'}
        variant="primary"
        disabled={!canGenerate}
        onPress={generate}
      />
      {repurpose.data?.drafts.map((draft) => (
        // A new result starts over, so that it never shows edits of the last one.
        <DraftEditor key={`${draft.platform}:${repurpose.submittedAt}`} draft={draft} />
      ))}
    </Sheet>
  );
}
