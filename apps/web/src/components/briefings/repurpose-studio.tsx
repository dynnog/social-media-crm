import {
  countCharacters,
  describeDraftsLeft,
  MAX_SOURCE_CHARACTERS,
  POST_LIMITS,
  REPURPOSE_TARGETS,
  SOURCE_PLATFORMS,
  type RepurposeDraft,
  type RepurposeInput,
  type RepurposeTarget,
  type SourcePlatform,
} from '@social-crm/core';
import { useState } from 'react';
import { PLATFORM_LABELS } from '../../lib/labels';
import { useOwnPosts, useRepurpose, useUsage } from '../../lib/queries';
import { PlatformIcon } from '../platform-icon';
import { Button, ErrorText, FIELD, Pill } from '../ui';

const LABEL = 'text-sm font-semibold';
const sourceLabel = (platform: SourcePlatform): string =>
  platform === 'other' ? 'Somewhere else' : PLATFORM_LABELS[platform];

function DraftEditor({ draft }: { draft: RepurposeDraft }) {
  const [text, setText] = useState(draft.text);
  const [copyResult, setCopyResult] = useState('');
  const { platform } = draft;
  const name = PLATFORM_LABELS[platform];
  const count = countCharacters(platform, text);
  const isTooLong = count > POST_LIMITS[platform];
  const id = `draft-${platform}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyResult('Copied');
    } catch {
      setCopyResult("Couldn't copy. Select the text and copy it yourself.");
    }
  };

  return (
    <li className="rounded-xl border border-line bg-surface p-4">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-semibold">
        <PlatformIcon platform={platform} />
        {name} draft
      </label>
      <textarea
        id={id}
        rows={platform === 'x' ? 6 : 10}
        value={text}
        aria-invalid={isTooLong}
        aria-describedby={`${id}-count`}
        onChange={(event) => {
          setText(event.target.value);
          setCopyResult('');
        }}
        className={`${FIELD} mt-2 resize-y`}
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p
          id={`${id}-count`}
          className={`text-sm tabular-nums ${isTooLong ? 'font-semibold text-danger' : 'text-muted'}`}
        >
          {count.toLocaleString('en')} / {POST_LIMITS[platform].toLocaleString('en')}
          {isTooLong && ', too long to post'}
        </p>
        <div className="flex items-center gap-3">
          <p role="status" className="text-sm text-muted">
            {copyResult}
          </p>
          <Button aria-label={`Copy ${name} draft`} onClick={() => void copy()}>
            Copy draft
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Turns a post, or pasted content such as a video transcript, into drafts for other platforms. */
export function RepurposeStudio({ postId }: { postId: string | null }) {
  const [usesPost, setUsesPost] = useState(postId !== null);
  const [selectedPostId, setSelectedPostId] = useState(postId ?? '');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [sourcePlatform, setSourcePlatform] = useState<SourcePlatform>('youtube');
  const [sourceUrl, setSourceUrl] = useState('');
  const [targets, setTargets] = useState<RepurposeTarget[]>([]);
  const [tone, setTone] = useState('');
  const [notes, setNotes] = useState('');
  const [callToAction, setCallToAction] = useState('');
  const ownPosts = useOwnPosts();
  const repurpose = useRepurpose();
  const draftQuota = useUsage().data?.aiDrafts;

  const posts = ownPosts.data?.items ?? [];
  const isTooLong = content.trim().length > MAX_SOURCE_CHARACTERS;
  const hasSource = usesPost
    ? selectedPostId !== ''
    : title.trim() !== '' && content.trim() !== '' && !isTooLong;
  const isOverQuota = draftQuota !== undefined && targets.length > draftQuota.left;
  const canGenerate = hasSource && targets.length > 0 && !isOverQuota && !repurpose.isPending;

  const generate = () => {
    if (!canGenerate) return;
    const input: Omit<RepurposeInput, 'userId'> = {
      ...(usesPost
        ? { sourcePostId: selectedPostId }
        : {
            title,
            contentOrTranscript: content,
            sourcePlatform,
            ...(sourceUrl.trim() && { sourceUrl: sourceUrl.trim() }),
          }),
      targetPlatforms: targets,
      ...(tone.trim() && { tone }),
      ...(notes.trim() && { notes }),
      ...(callToAction.trim() && { callToAction }),
    };
    repurpose.mutate(input);
  };

  return (
    <>
      <form
        className="space-y-5 rounded-xl border border-line bg-surface p-4"
        onSubmit={(event) => {
          event.preventDefault();
          generate();
        }}
      >
        <div role="group" aria-label="Source" className="flex flex-wrap gap-2">
          <Pill active={!usesPost} onClick={() => setUsesPost(false)}>
            Paste content
          </Pill>
          <Pill active={usesPost} onClick={() => setUsesPost(true)}>
            Use one of my posts
          </Pill>
        </div>

        {usesPost ? (
          <div>
            <label htmlFor="source-post" className={LABEL}>
              Post
            </label>
            <select
              id="source-post"
              value={selectedPostId}
              onChange={(event) => setSelectedPostId(event.target.value)}
              className={`${FIELD} mt-2`}
            >
              <option value="">Choose a post</option>
              {postId && !posts.some((post) => post.id === postId) && (
                <option value={postId}>The post you opened this from</option>
              )}
              {posts.map((post) => (
                <option key={post.id} value={post.id}>
                  {PLATFORM_LABELS[post.platform]}: {(post.title ?? post.body).slice(0, 80) || '(no text)'}
                </option>
              ))}
            </select>
            {ownPosts.isError && (
              <p role="alert" className="mt-2 text-sm text-danger">
                Couldn't load your posts. {ownPosts.error.message}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
              <div>
                <label htmlFor="source-title" className={LABEL}>
                  Title
                </label>
                <input
                  id="source-title"
                  maxLength={300}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className={`${FIELD} mt-2`}
                />
              </div>
              <div>
                <label htmlFor="source-platform" className={LABEL}>
                  From
                </label>
                <select
                  id="source-platform"
                  value={sourcePlatform}
                  onChange={(event) => {
                    const chosen = SOURCE_PLATFORMS.find((option) => option === event.target.value);
                    if (chosen) setSourcePlatform(chosen);
                  }}
                  className={`${FIELD} mt-2`}
                >
                  {SOURCE_PLATFORMS.map((platform) => (
                    <option key={platform} value={platform}>
                      {sourceLabel(platform)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="source-content" className={LABEL}>
                Transcript, summary or text
              </label>
              <textarea
                id="source-content"
                rows={8}
                value={content}
                aria-invalid={isTooLong}
                aria-describedby="source-content-count"
                onChange={(event) => setContent(event.target.value)}
                className={`${FIELD} mt-2 resize-y`}
              />
              <p
                id="source-content-count"
                className={`mt-1 text-xs ${isTooLong ? 'text-danger' : 'text-muted'}`}
              >
                {content.trim().length.toLocaleString('en')} of{' '}
                {MAX_SOURCE_CHARACTERS.toLocaleString('en')} characters
                {isTooLong && '. Shorten it, or paste a summary instead'}
              </p>
            </div>
            <div>
              <label htmlFor="source-url" className={LABEL}>
                Link (optional)
              </label>
              <input
                id="source-url"
                type="url"
                placeholder="https://youtu.be/…"
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                className={`${FIELD} mt-2`}
              />
            </div>
          </>
        )}

        <fieldset>
          <legend className={LABEL}>Write drafts for</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {REPURPOSE_TARGETS.map((platform) => (
              <Pill
                key={platform}
                active={targets.includes(platform)}
                onClick={() =>
                  setTargets((current) =>
                    current.includes(platform)
                      ? current.filter((other) => other !== platform)
                      : [...current, platform],
                  )
                }
              >
                <span aria-hidden="true">{targets.includes(platform) ? '✓' : '+'}</span>
                {PLATFORM_LABELS[platform]}
              </Pill>
            ))}
          </div>
        </fieldset>

        <details>
          <summary className="cursor-pointer text-sm font-semibold">More options</summary>
          <div className="mt-3 space-y-4">
            {(
              [
                ['tone', 'Tone', 'Friendly and direct', tone, setTone, 500],
                ['cta', 'Call to action', 'Subscribe for part two', callToAction, setCallToAction, 500],
                ['notes', 'Notes', 'Mention the giveaway', notes, setNotes, 2_000],
              ] as const
            ).map(([key, label, placeholder, value, setValue, maxLength]) => (
              <div key={key}>
                <label htmlFor={`wish-${key}`} className={LABEL}>
                  {label}
                </label>
                <input
                  id={`wish-${key}`}
                  maxLength={maxLength}
                  placeholder={placeholder}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  className={`${FIELD} mt-2`}
                />
              </div>
            ))}
          </div>
        </details>

        {repurpose.isError && (
          <p role="alert" className="rounded-lg border border-danger p-3 text-sm text-danger">
            Couldn't write the drafts. <ErrorText error={repurpose.error} />
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-sm text-muted">
            {repurpose.isPending
              ? 'Writing. This can take a minute or two.'
              : 'Drafts are never posted for you.'}
            {draftQuota && (
              <span className={`block ${isOverQuota || draftQuota.left === 0 ? 'text-danger' : ''}`}>
                {describeDraftsLeft(draftQuota)}
              </span>
            )}
          </p>
          <Button type="submit" variant="primary" disabled={!canGenerate}>
            {repurpose.isPending ? 'Writing…' : 'Generate drafts'}
          </Button>
        </div>
      </form>

      {repurpose.data && (
        <section aria-label="Drafts" className="mt-6">
          <h2 className="font-bold">Drafts</h2>
          <ul className="mt-3 space-y-3">
            {repurpose.data.drafts.map((draft) => (
              // A new result starts over, so that it never shows edits of the last one.
              <DraftEditor key={`${draft.platform}:${repurpose.submittedAt}`} draft={draft} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
