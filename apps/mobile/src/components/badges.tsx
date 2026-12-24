import {
  isFollowUpDue,
  stageLabel,
  tagLabel,
  WATCHLIST_PLATFORMS,
  WATCHLIST_TAG,
  type ContactSummary,
  type CrmContact,
  type Platform,
} from '@social-crm/core/client';
import { Pressable, Switch, View } from 'react-native';
import { formatRelative } from '../lib/labels';
import { useFeedSelection, useTriage } from '../lib/queries';
import { useColors } from '../lib/theme';
import { Badge, Button, Row, styles, Txt } from './ui';

const MAX_TAGS_SHOWN = 3;

/** Marks an author as a contact, with where they are in a pipeline, and leads to them. */
export function ContactBadge({ contact, onOpen }: { contact: ContactSummary; onOpen: () => void }) {
  const stage = stageLabel(contact);
  const tags = contact.tags.slice(0, MAX_TAGS_SHOWN).map(tagLabel);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[`Contact: ${contact.displayName}`, stage, ...tags].filter(Boolean).join(', ')}
      hitSlop={6}
      onPress={onOpen}
      style={styles.row}
    >
      <Txt size="small" bold tone="accent">
        Contact
      </Txt>
      {stage && <Badge label={stage} tone="ink" />}
      {tags.map((tag) => (
        <Badge key={tag} label={tag} />
      ))}
    </Pressable>
  );
}

export function FollowUpBadge({ contact }: { contact: Pick<CrmContact, 'nextFollowUpAt'> }) {
  if (!contact.nextFollowUpAt) return null;
  return isFollowUpDue(contact) ? (
    <Badge label="Follow-up due" tone="danger" />
  ) : (
    <Badge label={`Follow up ${formatRelative(contact.nextFollowUpAt)}`} />
  );
}

/** Says how many comments wait for an answer, and lets the user clear them without one. */
export function NeedsReply({ postId, count }: { postId: string; count: number }) {
  const triage = useTriage(postId);
  return (
    <View style={{ gap: 4 }}>
      <View style={styles.between}>
        <Txt bold style={styles.shrink}>
          {count === 1 ? '1 comment needs a reply' : `${count} comments need a reply`}
        </Txt>
        <Button label="Mark handled" variant="text" disabled={triage.isPending} onPress={() => triage.mutate()} />
      </View>
      {triage.isError && (
        <Txt tone="danger">Couldn't mark it as handled. {triage.error.message}</Txt>
      )}
    </View>
  );
}

const isReadBySync = (platform: Platform): boolean =>
  WATCHLIST_PLATFORMS.some((readable) => readable === platform);

/** Chooses whether sync reads the contact's posts. Applies at once. */
export function FeedToggle({ contact }: { contact: CrmContact }) {
  const colors = useColors();
  const selection = useFeedSelection();
  const isStored = contact.tags.includes(WATCHLIST_TAG);
  // What was just chosen, until the contact is loaded again.
  const isOn = selection.isPending ? selection.variables.includeIds.length > 0 : isStored;
  return (
    <View style={{ gap: 4 }}>
      <Row>
        <Switch
          accessibilityLabel={`Show in feed: ${contact.displayName}`}
          value={isOn}
          disabled={selection.isPending}
          trackColor={{ true: colors.accent, false: colors.line }}
          onValueChange={(isWanted) =>
            selection.mutate(
              isWanted
                ? { includeIds: [contact.id], excludeIds: [] }
                : { includeIds: [], excludeIds: [contact.id] },
            )
          }
        />
        <Txt>Show in feed</Txt>
      </Row>
      {isOn && !contact.handles.some(({ platform }) => isReadBySync(platform)) && (
        <Txt size="small" tone="muted">
          Sync can only read public Instagram, Threads and X posts. Add one of those handles.
        </Txt>
      )}
      {selection.isError && <Txt tone="danger">Couldn't change it. {selection.error.message}</Txt>}
    </View>
  );
}
