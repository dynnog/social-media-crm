import {
  crmContactHandleSchema,
  firstStageOf,
  linkedInHandleOf,
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  PIPELINE_TRACKS,
  stagesOf,
  tagSchema,
  WATCHLIST_TAG,
  type PipelinePosition,
  type Platform,
} from '@social-crm/core';
import { useRef, useState } from 'react';
import type { ContactValues } from '../../lib/api-client';
import { CONTACT_PLATFORMS, PLATFORM_LABELS, SUGGESTED_TAGS, tagLabel } from '../../lib/labels';
import { Button, ErrorText, FIELD, Pill } from '../ui';
import { WatchlistNote } from './badges';

interface HandleRow {
  key: string;
  platform: Platform;
  handle: string;
}

const newRow = (platform: Platform = 'instagram', handle = ''): HandleRow => ({
  key: crypto.randomUUID(),
  platform,
  handle,
});

const isBlank = (row: HandleRow): boolean => row.handle.trim() === '';
const isValid = (row: HandleRow): boolean => crmContactHandleSchema.safeParse(row).success;

/** Adds comma-separated tags the way the API will store them. */
function addTags(tags: string[], text: string): string[] {
  const added = text.split(',').flatMap((part) => tagSchema.safeParse(part).data ?? []);
  return [...new Set([...tags, ...added])];
}

function TagEditor({
  tags,
  text,
  onChange,
}: {
  tags: string[];
  /** A tag being typed. It is kept outside, so that saving includes it. */
  text: string;
  onChange: (tags: string[], text: string) => void;
}) {
  const toggle = (tag: string) =>
    onChange(tags.includes(tag) ? tags.filter((other) => other !== tag) : [...tags, tag], text);
  const custom = tags.filter((tag) => !SUGGESTED_TAGS.includes(tag));
  return (
    <fieldset>
      <legend className="text-sm font-semibold">Tags</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {SUGGESTED_TAGS.map((tag) => (
          <Pill key={tag} active={tags.includes(tag)} onClick={() => toggle(tag)}>
            <span aria-hidden="true">{tags.includes(tag) ? '✓' : '+'}</span>
            {tagLabel(tag)}
          </Pill>
        ))}
        {custom.map((tag) => (
          <button
            key={tag}
            type="button"
            aria-label={`Remove tag ${tag}`}
            onClick={() => toggle(tag)}
            className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-line px-3 text-sm font-medium"
          >
            <span className="truncate">{tag}</span>
            <span aria-hidden="true">×</span>
          </button>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <input
          aria-label="New tag"
          placeholder="Another tag"
          value={text}
          maxLength={50}
          onChange={(event) => onChange(tags, event.target.value)}
          onKeyDown={(event) => {
            // Enter would otherwise save the whole form. While composing, it picks a character.
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onChange(addTags(tags, text), '');
          }}
          className={FIELD}
        />
        <Button disabled={text.trim() === ''} onClick={() => onChange(addTags(tags, text), '')}>
          Add
        </Button>
      </div>
    </fieldset>
  );
}

function HandleEditor({
  rows,
  showsErrors,
  onChange,
}: {
  rows: HandleRow[];
  showsErrors: boolean;
  onChange: (rows: HandleRow[]) => void;
}) {
  const edit = (key: string, change: Partial<HandleRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  return (
    <fieldset>
      <legend className="text-sm font-semibold">Handles</legend>
      <ul className="mt-2 space-y-2">
        {rows.map((row, index) => {
          const position = index + 1;
          const hasError = showsErrors && !isBlank(row) && !isValid(row);
          // A platform without an adapter can still have been saved through the API.
          const platforms: Platform[] = [...new Set([...CONTACT_PLATFORMS, row.platform])];
          return (
            <li key={row.key}>
              <div className="flex gap-2">
                <select
                  aria-label={`Platform ${position}`}
                  value={row.platform}
                  onChange={(event) => {
                    const platform = platforms.find((option) => option === event.target.value);
                    if (platform) edit(row.key, { platform });
                  }}
                  className="rounded-lg border border-line bg-canvas px-2 text-base sm:text-sm"
                >
                  {platforms.map((platform) => (
                    <option key={platform} value={platform}>
                      {PLATFORM_LABELS[platform]}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Handle ${position}`}
                  aria-invalid={hasError}
                  aria-describedby={hasError ? `${row.key}-error` : undefined}
                  placeholder="maya.makes"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={row.handle}
                  onChange={(event) => {
                    const { value } = event.target;
                    // People have the link to a profile at hand, not the handle in it.
                    const linked = row.platform === 'linkedin' ? linkedInHandleOf(value) : null;
                    edit(row.key, { handle: linked ?? value });
                  }}
                  className={`${FIELD} min-w-0`}
                />
                <Button
                  aria-label={`Remove handle ${position}`}
                  onClick={() => onChange(rows.filter((other) => other.key !== row.key))}
                >
                  ×
                </Button>
              </div>
              {hasError && (
                <p id={`${row.key}-error`} className="mt-1 text-sm text-danger">
                  Enter only the handle, such as maya.makes, without spaces or a link.
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <Button className="mt-2" onClick={() => onChange([...rows, newRow()])}>
        Add handle
      </Button>
    </fieldset>
  );
}

function PipelineEditor({
  position: { pipelineTrack, pipelineStage },
  onChange,
}: {
  position: PipelinePosition;
  onChange: (position: PipelinePosition) => void;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-semibold">Pipeline (optional)</legend>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <select
          aria-label="Pipeline"
          value={pipelineTrack ?? ''}
          onChange={(event) => {
            const track = PIPELINE_TRACKS.find((option) => option === event.target.value) ?? null;
            onChange({ pipelineTrack: track, pipelineStage: track && firstStageOf(track) });
          }}
          className={FIELD}
        >
          <option value="">Not in a pipeline</option>
          {PIPELINE_TRACKS.map((track) => (
            <option key={track} value={track}>
              {PIPELINE_TRACK_LABELS[track]}
            </option>
          ))}
        </select>
        {pipelineTrack && (
          <select
            aria-label="Stage"
            value={pipelineStage ?? ''}
            onChange={(event) => {
              const stage = stagesOf(pipelineTrack).find((option) => option === event.target.value);
              if (stage) onChange({ pipelineTrack, pipelineStage: stage });
            }}
            className={FIELD}
          >
            {stagesOf(pipelineTrack).map((stage) => (
              <option key={stage} value={stage}>
                {PIPELINE_STAGE_LABELS[stage]}
              </option>
            ))}
          </select>
        )}
      </div>
    </fieldset>
  );
}

/** As a `datetime-local` input has it: local time, to the minute. */
function toLocalInput(timestamp: string | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ContactForm({
  initial,
  submitLabel,
  isSaving,
  error,
  onSubmit,
  onCancel,
}: {
  initial: ContactValues;
  submitLabel: string;
  isSaving: boolean;
  error: Error | null;
  onSubmit: (values: ContactValues) => void;
  onCancel: () => void;
}) {
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [notes, setNotes] = useState(initial.notes);
  const [tags, setTags] = useState(initial.tags);
  const [tagText, setTagText] = useState('');
  const [rows, setRows] = useState(() =>
    initial.handles.length > 0
      ? initial.handles.map(({ platform, handle }) => newRow(platform, handle))
      : [newRow()],
  );
  const [position, setPosition] = useState<PipelinePosition>({
    pipelineTrack: initial.pipelineTrack,
    pipelineStage: initial.pipelineStage,
  });
  const initialFollowUpAt = toLocalInput(initial.nextFollowUpAt);
  const [followUpAt, setFollowUpAt] = useState(initialFollowUpAt);
  const [followUpNote, setFollowUpNote] = useState(initial.nextFollowUpNote ?? '');
  const [followUpError, setFollowUpError] = useState('');
  const followUpInput = useRef<HTMLInputElement>(null);
  const [showsErrors, setShowsErrors] = useState(false);
  const used = rows.filter((row) => !isBlank(row));

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (isSaving) return;
        // A half-typed date reads as empty, but the browser knows.
        const dateError = followUpInput.current?.validity.badInput
          ? 'Enter the whole date and time.'
          : followUpNote.trim() !== '' && followUpAt === ''
            ? 'Choose when to follow up, or remove the note.'
            : '';
        setFollowUpError(dateError);
        if (displayName.trim() === '' || !used.every(isValid) || dateError) {
          setShowsErrors(true);
          return;
        }
        // Unchanged, so keep the seconds that the input does not show.
        const isSameTime = followUpAt === initialFollowUpAt;
        const chosenTime = followUpAt === '' ? null : new Date(followUpAt).toISOString();
        onSubmit({
          displayName,
          notes,
          tags: addTags(tags, tagText),
          handles: used.map(({ platform, handle }) => ({ platform, handle })),
          ...position,
          nextFollowUpAt: isSameTime ? initial.nextFollowUpAt : chosenTime,
          nextFollowUpNote: followUpNote.trim() || null,
        });
      }}
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        <div>
          <label htmlFor="contact-name" className="text-sm font-semibold">
            Display name
          </label>
          <input
            id="contact-name"
            required
            maxLength={200}
            value={displayName}
            aria-invalid={showsErrors && displayName.trim() === ''}
            aria-describedby="contact-name-error"
            onChange={(event) => setDisplayName(event.target.value)}
            className={`${FIELD} mt-2`}
          />
          <p id="contact-name-error" className="mt-1 text-sm text-danger empty:hidden">
            {showsErrors && displayName.trim() === '' && 'Enter a name.'}
          </p>
        </div>
        <HandleEditor rows={rows} showsErrors={showsErrors} onChange={setRows} />
        <div className="space-y-2">
          <TagEditor
            tags={tags}
            text={tagText}
            onChange={(nextTags, nextText) => {
              setTags(nextTags);
              setTagText(nextText);
            }}
          />
          {tags.includes(WATCHLIST_TAG) && (
            <WatchlistNote platforms={used.map((row) => row.platform)} />
          )}
        </div>
        <PipelineEditor position={position} onChange={setPosition} />
        <fieldset>
          <legend className="text-sm font-semibold">Follow-up (optional)</legend>
          <label htmlFor="contact-follow-up" className="mt-2 block text-sm text-muted">
            Date and time
          </label>
          <input
            id="contact-follow-up"
            ref={followUpInput}
            type="datetime-local"
            value={followUpAt}
            aria-invalid={followUpError !== ''}
            aria-describedby="contact-follow-up-error"
            onChange={(event) => {
              setFollowUpAt(event.target.value);
              setFollowUpError('');
            }}
            className={`${FIELD} mt-1`}
          />
          <p id="contact-follow-up-error" className="mt-1 text-sm text-danger empty:hidden">
            {followUpError}
          </p>
          <label htmlFor="contact-follow-up-note" className="mt-2 block text-sm text-muted">
            What to follow up on
          </label>
          <input
            id="contact-follow-up-note"
            maxLength={1_000}
            value={followUpNote}
            onChange={(event) => {
              setFollowUpNote(event.target.value);
              // Without a note the date is optional again, unless it is only half typed.
              const isDateBroken = followUpInput.current?.validity.badInput;
              if (event.target.value.trim() === '' && !isDateBroken) setFollowUpError('');
            }}
            className={`${FIELD} mt-1`}
          />
        </fieldset>
        <div>
          <label htmlFor="contact-notes" className="text-sm font-semibold">
            Private notes
          </label>
          <textarea
            id="contact-notes"
            rows={5}
            maxLength={10_000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className={`${FIELD} mt-2 resize-y`}
          />
        </div>
      </div>
      <footer className="border-t border-line p-4">
        {error && (
          <p role="alert" className="mb-3 rounded-lg border border-danger p-3 text-sm text-danger">
            <ErrorText error={error} />
          </p>
        )}
        <div className="flex justify-end gap-3">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={isSaving}>
            {isSaving ? 'Saving…' : submitLabel}
          </Button>
        </div>
      </footer>
    </form>
  );
}
