import {
  NOT_IN_PIPELINE,
  PIPELINE_TRACK_LABELS,
  PLATFORM_LABELS,
  tagLabel,
  type ContactDetail,
  type CrmContactHandle,
  type FeedPost,
} from '@social-crm/core/client';
import { useState } from 'react';
import type { ContactValues } from '../lib/api-client';
import { profileUrl } from '../lib/deep-links';
import { visitSocial } from '../lib/interaction-return';
import { describeInteraction, formatTime } from '../lib/labels';
import {
  useCompleteFollowUp,
  useContact,
  useCreateContact,
  useRecordInteraction,
  useUpdateContact,
} from '../lib/queries';
import { FeedToggle, FollowUpBadge } from './badges';
import { ContactFormSheet } from './contact-form';
import { MoveStage } from './move-stage';
import { PlatformLabel } from './platform-label';
import { Sheet } from './sheet';
import { Badge, Button, Card, ErrorState, Loading, Row, Txt } from './ui';

const EMPTY: ContactValues = {
  displayName: '',
  notes: '',
  tags: [],
  handles: [],
  ...NOT_IN_PIPELINE,
  nextFollowUpAt: null,
  nextFollowUpNote: null,
};

/** Fills in the form for the author of a post or comment. */
export const contactFrom = (
  item: Pick<FeedPost, 'platform' | 'authorHandle' | 'authorDisplayName'>,
): Partial<ContactValues> => ({
  displayName: item.authorDisplayName,
  handles: [{ platform: item.platform, handle: item.authorHandle }],
});

export function NewContactSheet({
  initial,
  onClose,
}: {
  initial?: Partial<ContactValues>;
  onClose: () => void;
}) {
  const create = useCreateContact(onClose);
  return (
    <ContactFormSheet
      title="New contact"
      initial={{ ...EMPTY, ...initial }}
      submitLabel="Save contact"
      isSaving={create.isPending}
      error={create.error}
      onSubmit={(values) => create.mutate(values)}
      onClose={onClose}
    />
  );
}

function EditContactSheet({ contact, onClose }: { contact: ContactDetail; onClose: () => void }) {
  const update = useUpdateContact(contact.id, onClose);
  return (
    <ContactFormSheet
      title="Edit contact"
      initial={contact}
      submitLabel="Save changes"
      isSaving={update.isPending}
      error={update.error}
      onSubmit={(values) => update.mutate(values)}
      onClose={onClose}
    />
  );
}

function FollowUp({ contact }: { contact: ContactDetail }) {
  const complete = useCompleteFollowUp(contact.id);
  if (!contact.nextFollowUpAt) {
    return complete.isSuccess ? <Txt tone="muted">Follow-up completed.</Txt> : null;
  }
  return (
    <Card>
      <Row>
        <FollowUpBadge contact={contact} />
        <Txt size="small" tone="muted">
          {formatTime(contact.nextFollowUpAt)}
        </Txt>
      </Row>
      {contact.nextFollowUpNote && <Txt>{contact.nextFollowUpNote}</Txt>}
      {complete.isError && (
        <Txt tone="danger">Couldn't complete it. {complete.error.message}</Txt>
      )}
      <Button
        label="Complete follow-up"
        variant="primary"
        disabled={complete.isPending}
        onPress={() => complete.mutate()}
      />
    </Card>
  );
}

function LastInteraction({ contact }: { contact: ContactDetail }) {
  const interaction = useRecordInteraction(contact.id);
  return (
    <Card>
      <Txt>{describeInteraction(contact.lastInteractionAt)}</Txt>
      {interaction.isError && <Txt tone="danger">Couldn't log it. {interaction.error.message}</Txt>}
      <Button
        label="Log interaction"
        disabled={interaction.isPending}
        onPress={() => interaction.mutate()}
      />
    </Card>
  );
}

function Handle({ contact, handle }: { contact: ContactDetail; handle: CrmContactHandle }) {
  const [couldNotOpen, setCouldNotOpen] = useState(false);
  const { platform } = handle;
  const url = profileUrl(handle);
  const name = platform === 'linkedin' ? handle.handle : `@${handle.handle}`;
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <PlatformLabel platform={platform} text={name} />
      {couldNotOpen && <Txt tone="danger">Can't be opened on this phone.</Txt>}
      {url && (
        <Button
          label="Open"
          spokenLabel={`Open ${name} on ${PLATFORM_LABELS[platform]}`}
          variant="text"
          onPress={() =>
            void visitSocial(url, { platform, postId: null, name: contact.displayName, contact }).then(
              (isOpen) => setCouldNotOpen(!isOpen),
            )
          }
        />
      )}
    </Row>
  );
}

function Details({ contact }: { contact: ContactDetail }) {
  return (
    <>
      <FollowUp contact={contact} />
      <LastInteraction contact={contact} />
      <FeedToggle contact={contact} />
      {contact.pipelineTrack && (
        <Card>
          <Txt bold>{PIPELINE_TRACK_LABELS[contact.pipelineTrack]}</Txt>
          <MoveStage contact={contact} />
        </Card>
      )}
      <Card>
        <Txt bold>Handles</Txt>
        {contact.handles.length === 0 && (
          <Txt tone="muted">No handles yet. Add one to link this contact to their posts.</Txt>
        )}
        {contact.handles.map((handle) => (
          <Handle key={`${handle.platform}:${handle.handle}`} contact={contact} handle={handle} />
        ))}
      </Card>
      {contact.tags.length > 0 && (
        <Row>
          {contact.tags.map((tag) => (
            <Badge key={tag} label={tagLabel(tag)} />
          ))}
        </Row>
      )}
      <Card>
        <Txt bold>Private notes</Txt>
        <Txt tone={contact.notes ? 'ink' : 'muted'}>{contact.notes || 'No notes yet.'}</Txt>
      </Card>
    </>
  );
}

/** One contact: their details, and the form to change them. */
export function ContactSheet({ contactId, onClose }: { contactId: string; onClose: () => void }) {
  const [isEditing, setIsEditing] = useState(false);
  const contact = useContact(contactId);
  return (
    <Sheet
      title={contact.data?.displayName ?? 'Contact'}
      onClose={onClose}
      footer={
        contact.data && <Button label="Edit" variant="primary" onPress={() => setIsEditing(true)} />
      }
    >
      {contact.data ? (
        <Details contact={contact.data} />
      ) : contact.isError ? (
        <ErrorState
          title="Couldn't load this contact"
          error={contact.error}
          onRetry={() => void contact.refetch()}
        />
      ) : (
        <Loading label="Loading contact" />
      )}
      {isEditing && contact.data && (
        <EditContactSheet contact={contact.data} onClose={() => setIsEditing(false)} />
      )}
    </Sheet>
  );
}
