import { NOT_IN_PIPELINE, type FeedPost } from '@social-crm/core';
import { useState } from 'react';
import type { ContactValues } from '../../lib/api-client';
import { useContact, useCreateContact, useUpdateContact } from '../../lib/queries';
import { Drawer, ErrorState, Skeleton } from '../ui';
import { ContactDetails } from './contact-details';
import { ContactForm } from './contact-form';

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

function NewContactForm({ initial, onDone }: { initial: ContactValues; onDone: () => void }) {
  const create = useCreateContact(onDone);
  return (
    <ContactForm
      initial={initial}
      submitLabel="Save contact"
      isSaving={create.isPending}
      error={create.error}
      onSubmit={(values) => create.mutate(values)}
      onCancel={onDone}
    />
  );
}

export function NewContactDrawer({
  initial,
  onClose,
}: {
  initial?: Partial<ContactValues>;
  onClose: () => void;
}) {
  return (
    <Drawer title="New contact" closeOnBackdrop={false} onClose={onClose}>
      {(close) => <NewContactForm initial={{ ...EMPTY, ...initial }} onDone={close} />}
    </Drawer>
  );
}

function EditContactForm({
  contactId,
  initial,
  onDone,
}: {
  contactId: string;
  initial: ContactValues;
  onDone: () => void;
}) {
  const update = useUpdateContact(contactId, onDone);
  return (
    <ContactForm
      initial={initial}
      submitLabel="Save changes"
      isSaving={update.isPending}
      error={update.error}
      onSubmit={(values) => update.mutate(values)}
      onCancel={onDone}
    />
  );
}

/** One contact: its details, and the form to change them. */
export function ContactDrawer({
  contactId,
  onOpenPost,
  onClose,
}: {
  contactId: string;
  onOpenPost: (post: FeedPost) => void;
  onClose: () => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const contact = useContact(contactId);
  const title = isEditing ? 'Edit contact' : (contact.data?.displayName ?? 'Contact');

  return (
    <Drawer title={title} closeOnBackdrop={!isEditing} onClose={onClose}>
      {(close) =>
        contact.data ? (
          isEditing ? (
            <EditContactForm
              contactId={contactId}
              initial={contact.data}
              onDone={() => setIsEditing(false)}
            />
          ) : (
            <ContactDetails
              contact={contact.data}
              onOpenPost={onOpenPost}
              onEdit={() => setIsEditing(true)}
              onDeleted={close}
            />
          )
        ) : (
          <div className="p-4">
            {contact.isError ? (
              <ErrorState
                title="Couldn't load this contact"
                error={contact.error}
                onRetry={() => void contact.refetch()}
              />
            ) : (
              <Skeleton label="Loading contact" rows={3} rowClass="h-20" />
            )}
          </div>
        )
      }
    </Drawer>
  );
}
