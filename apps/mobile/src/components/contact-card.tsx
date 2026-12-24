import { stageLabel, type CrmContact } from '@social-crm/core/client';
import { Pressable } from 'react-native';
import { describeInteraction } from '../lib/labels';
import { FeedToggle, FollowUpBadge } from './badges';
import { MoveStage } from './move-stage';
import { PlatformLabel } from './platform-label';
import { Badge, Card, Row, Txt } from './ui';

export function ContactCard({
  contact,
  isInPipeline = false,
  onOpen,
}: {
  contact: CrmContact;
  /** In the pipeline view, where the way to the next stage matters more than the feed. */
  isInPipeline?: boolean;
  onOpen: (contactId: string) => void;
}) {
  const stage = stageLabel(contact);
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open contact: ${contact.displayName}`}
        onPress={() => onOpen(contact.id)}
        style={{ gap: 6 }}
      >
        <Txt size="title" bold>
          {contact.displayName}
        </Txt>
        <Row style={{ columnGap: 14 }}>
          {contact.handles.map(({ platform, handle }) => (
            <PlatformLabel
              key={`${platform}:${handle}`}
              platform={platform}
              text={platform === 'linkedin' ? handle : `@${handle}`}
            />
          ))}
        </Row>
        <Row>
          <FollowUpBadge contact={contact} />
          {!isInPipeline && stage && <Badge label={stage} tone="ink" />}
        </Row>
        <Txt size="small" tone="muted">
          {describeInteraction(contact.lastInteractionAt)}
        </Txt>
      </Pressable>
      {isInPipeline ? <MoveStage contact={contact} /> : <FeedToggle contact={contact} />}
    </Card>
  );
}
