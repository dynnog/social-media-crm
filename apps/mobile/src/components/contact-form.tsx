import {
  CONTACT_PLATFORMS,
  crmContactHandleSchema,
  firstStageOf,
  linkedInHandleOf,
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  PIPELINE_TRACKS,
  PLATFORM_LABELS,
  stagesOf,
  SUGGESTED_TAGS,
  tagLabel,
  tagSchema,
  type PipelinePosition,
  type Platform,
} from '@social-crm/core/client';
import { useState } from 'react';
import { View } from 'react-native';
import type { ContactValues } from '../lib/api-client';
import { fromLocalFields, toLocalFields } from '../lib/labels';
import { Sheet } from './sheet';
import { Button, Field, Notice, Pill, Row, Select, styles, Txt } from './ui';

interface HandleRow {
  key: number;
  platform: Platform;
  handle: string;
}

let lastKey = 0;
const newRow = (platform: Platform = 'instagram', handle = ''): HandleRow => {
  lastKey += 1;
  return { key: lastKey, platform, handle };
};
const isBlank = (row: HandleRow): boolean => row.handle.trim() === '';
const isValid = (row: HandleRow): boolean => crmContactHandleSchema.safeParse(row).success;

/** Adds comma-separated tags the way the API will store them. */
function addTags(tags: string[], text: string): string[] {
  const added = text.split(',').flatMap((part) => tagSchema.safeParse(part).data ?? []);
  return [...new Set([...tags, ...added])];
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
  const edit = (key: number, change: Partial<HandleRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  return (
    <>
      <Txt bold>Handles</Txt>
      {rows.map((row, index) => {
        const position = index + 1;
        const isWrong = showsErrors && !isBlank(row) && !isValid(row);
        // A platform without an adapter can still have been saved through the API.
        const platforms: Platform[] = [...new Set([...CONTACT_PLATFORMS, row.platform])];
        return (
          <View key={row.key} style={{ gap: 4 }}>
            <View style={styles.between}>
              <Select
                label={`Platform ${position}`}
                value={row.platform}
                options={platforms.map((value) => ({ value, label: PLATFORM_LABELS[value] }))}
                onChange={(platform) => edit(row.key, { platform })}
              />
              <Field
                label={`Handle ${position}`}
                placeholder="maya.makes"
                autoCapitalize="none"
                autoCorrect={false}
                isInvalid={isWrong}
                value={row.handle}
                onChangeText={(text) => {
                  // People have the link to a profile at hand, not the handle in it.
                  const linked = row.platform === 'linkedin' ? linkedInHandleOf(text) : null;
                  edit(row.key, { handle: linked ?? text });
                }}
                style={styles.grow}
              />
              <Button
                label="×"
                spokenLabel={`Remove handle ${position}`}
                onPress={() => onChange(rows.filter((other) => other.key !== row.key))}
              />
            </View>
            {isWrong && (
              <Txt size="small" tone="danger">
                Enter only the handle, such as maya.makes, without spaces or a link.
              </Txt>
            )}
          </View>
        );
      })}
      <Row>
        <Button label="Add handle" onPress={() => onChange([...rows, newRow()])} />
      </Row>
    </>
  );
}

const NO_TRACK = 'none';

function PipelineEditor({
  position: { pipelineTrack, pipelineStage },
  onChange,
}: {
  position: PipelinePosition;
  onChange: (position: PipelinePosition) => void;
}) {
  return (
    <>
      <Txt bold>Pipeline (optional)</Txt>
      <Row>
        <Select
          label="Pipeline"
          value={pipelineTrack ?? NO_TRACK}
          options={[
            { value: NO_TRACK, label: 'Not in a pipeline' },
            ...PIPELINE_TRACKS.map((value) => ({ value, label: PIPELINE_TRACK_LABELS[value] })),
          ]}
          onChange={(value) => {
            const track = value === NO_TRACK ? null : value;
            onChange({ pipelineTrack: track, pipelineStage: track && firstStageOf(track) });
          }}
        />
        {pipelineTrack && (
          <Select
            label="Stage"
            value={pipelineStage}
            options={stagesOf(pipelineTrack).map((value) => ({
              value,
              label: PIPELINE_STAGE_LABELS[value],
            }))}
            onChange={(stage) => onChange({ pipelineTrack, pipelineStage: stage })}
          />
        )}
      </Row>
    </>
  );
}

const DAY_MS = 86_400_000;
const SHORTCUTS = [
  ['Tomorrow', 1],
  ['In 3 days', 3],
  ['In a week', 7],
] as const;

/** The form for a new contact or a stored one, on a sheet of its own. */
export function ContactFormSheet({
  title,
  initial,
  submitLabel,
  isSaving,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: ContactValues;
  submitLabel: string;
  isSaving: boolean;
  error: Error | null;
  onSubmit: (values: ContactValues) => void;
  onClose: () => void;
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
  const [initialTime] = useState(() => toLocalFields(initial.nextFollowUpAt));
  const [{ date, time }, setWhen] = useState(initialTime);
  const [followUpNote, setFollowUpNote] = useState(initial.nextFollowUpNote ?? '');
  const [showsErrors, setShowsErrors] = useState(false);

  const used = rows.filter((row) => !isBlank(row));
  const hasTime = date.trim() !== '' || time.trim() !== '';
  const followUpAt = fromLocalFields(date, time);
  const followUpError =
    hasTime && !followUpAt
      ? 'Enter the date as 2027-01-31 and the time as 09:00.'
      : followUpNote.trim() !== '' && !hasTime
        ? 'Choose when to follow up, or remove the note.'
        : null;
  const toggleTag = (tag: string) =>
    setTags(tags.includes(tag) ? tags.filter((other) => other !== tag) : [...tags, tag]);

  const submit = () => {
    if (displayName.trim() === '' || !used.every(isValid) || followUpError) {
      setShowsErrors(true);
      return;
    }
    // Unchanged, so keep the seconds that the fields do not show.
    const isSameTime = date === initialTime.date && time === initialTime.time;
    onSubmit({
      displayName,
      notes,
      tags: addTags(tags, tagText),
      handles: used.map(({ platform, handle }) => ({ platform, handle })),
      ...position,
      nextFollowUpAt: isSameTime ? initial.nextFollowUpAt : followUpAt,
      nextFollowUpNote: followUpNote.trim() || null,
    });
  };

  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          {error && (
            <Notice>
              <Txt tone="danger">{error.message}</Txt>
            </Notice>
          )}
          <Button
            label={isSaving ? 'Saving…' : submitLabel}
            variant="primary"
            disabled={isSaving}
            onPress={submit}
          />
        </>
      }
    >
      <Txt bold>Display name</Txt>
      <Field
        label="Display name"
        maxLength={200}
        value={displayName}
        isInvalid={showsErrors && displayName.trim() === ''}
        onChangeText={setDisplayName}
      />
      {showsErrors && displayName.trim() === '' && <Txt tone="danger">Enter a name.</Txt>}

      <HandleEditor rows={rows} showsErrors={showsErrors} onChange={setRows} />

      <Txt bold>Tags</Txt>
      <Row>
        {[...new Set([...SUGGESTED_TAGS, ...tags])].map((tag) => (
          <Pill
            key={tag}
            label={tagLabel(tag)}
            spokenLabel={`Tag ${tagLabel(tag)}`}
            active={tags.includes(tag)}
            onPress={() => toggleTag(tag)}
          />
        ))}
      </Row>
      <View style={styles.between}>
        <Field
          label="New tag"
          placeholder="Another tag"
          maxLength={50}
          autoCapitalize="none"
          value={tagText}
          onChangeText={setTagText}
          style={styles.grow}
        />
        <Button
          label="Add"
          spokenLabel="Add tag"
          disabled={tagText.trim() === ''}
          onPress={() => {
            setTags(addTags(tags, tagText));
            setTagText('');
          }}
        />
      </View>

      <PipelineEditor position={position} onChange={setPosition} />

      <Txt bold>Follow-up (optional)</Txt>
      <Row>
        {SHORTCUTS.map(([label, days]) => (
          <Pill
            key={label}
            label={label}
            active={false}
            onPress={() => {
              const day = new Date(Date.now() + days * DAY_MS).toISOString();
              setWhen({ date: toLocalFields(day).date, time: '09:00' });
            }}
          />
        ))}
        {hasTime && (
          <Pill
            label="None"
            spokenLabel="No follow-up"
            active={false}
            onPress={() => {
              setWhen({ date: '', time: '' });
              setFollowUpNote('');
            }}
          />
        )}
      </Row>
      <View style={styles.between}>
        <Field
          label="Follow-up date"
          placeholder="2027-01-31"
          value={date}
          isInvalid={showsErrors && followUpError !== null}
          onChangeText={(text) => setWhen({ date: text, time })}
          style={styles.grow}
        />
        <Field
          label="Follow-up time"
          placeholder="09:00"
          value={time}
          isInvalid={showsErrors && followUpError !== null}
          onChangeText={(text) => setWhen({ date, time: text })}
          style={styles.grow}
        />
      </View>
      {showsErrors && followUpError && <Txt tone="danger">{followUpError}</Txt>}
      <Field
        label="What to follow up on"
        placeholder="What to follow up on"
        maxLength={1_000}
        value={followUpNote}
        onChangeText={setFollowUpNote}
      />

      <Txt bold>Private notes</Txt>
      <Field label="Private notes" multiline maxLength={10_000} value={notes} onChangeText={setNotes} />
    </Sheet>
  );
}
