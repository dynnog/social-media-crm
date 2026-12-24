import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { ContactCard } from '../../src/components/contact-card';
import { ContactSheet, NewContactSheet } from '../../src/components/contact-detail-modal';
import { PipelineView } from '../../src/components/pipeline-view';
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  Loading,
  Pill,
  Row,
  styles,
  Txt,
} from '../../src/components/ui';
import { useContacts } from '../../src/lib/queries';
import { useSettled } from '../../src/lib/use-settled';

function ContactList({ onOpenContact }: { onOpenContact: (contactId: string) => void }) {
  const [search, setSearch] = useState('');
  const [isDueOnly, setIsDueOnly] = useState(false);
  const settled = useSettled(search.trim());
  const contacts = useContacts({
    // Clearing the search applies at once.
    search: search.trim() && settled,
    followUpDue: isDueOnly ? true : null,
    pipelineTrack: null,
  });
  const items = contacts.data?.pages.flatMap((page) => page.items) ?? [];
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = contacts;

  return (
    <>
      <View style={{ gap: 10, paddingHorizontal: 16, paddingBottom: 10 }}>
        <Field
          label="Search contacts"
          placeholder="Search names, handles and notes"
          maxLength={200}
          autoCapitalize="none"
          autoCorrect={false}
          value={search}
          onChangeText={setSearch}
        />
        <Row>
          <Pill label="Follow-up due" active={isDueOnly} onPress={() => setIsDueOnly(!isDueOnly)} />
        </Row>
      </View>
      <FlatList
        data={items}
        keyExtractor={(contact) => contact.id}
        contentContainerStyle={[styles.content, { paddingTop: 0 }]}
        keyboardShouldPersistTaps="handled"
        refreshing={contacts.isRefetching && !contacts.isPlaceholderData && !isFetchingNextPage}
        onRefresh={() => void contacts.refetch()}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void contacts.fetchNextPage();
        }}
        renderItem={({ item }) => <ContactCard contact={item} onOpen={onOpenContact} />}
        ListEmptyComponent={
          contacts.isError ? (
            <ErrorState
              title="Couldn't load your contacts"
              error={contacts.error}
              onRetry={() => void contacts.refetch()}
            />
          ) : contacts.isPending ? (
            <Loading label="Loading contacts" />
          ) : search.trim() || isDueOnly ? (
            <EmptyState title="No contacts match these filters" />
          ) : (
            <EmptyState title="No contacts yet">
              <Txt tone="muted">Add someone here, or tap + Save on a post or comment.</Txt>
            </EmptyState>
          )
        }
        ListFooterComponent={
          isFetchNextPageError ? (
            <Button
              label="Couldn't load more. Try again"
              onPress={() => void contacts.fetchNextPage()}
            />
          ) : isFetchingNextPage ? (
            <Loading label="Loading more contacts" />
          ) : undefined
        }
      />
    </>
  );
}

const VIEWS = ['List', 'Pipeline'] as const;

export default function ContactsScreen() {
  const [view, setView] = useState<(typeof VIEWS)[number]>('List');
  const [contactId, setContactId] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  return (
    <View style={styles.fill}>
      <View style={[styles.between, { paddingHorizontal: 16, paddingVertical: 10 }]}>
        <Txt size="heading" bold accessibilityRole="header">
          Contacts
        </Txt>
        <Button label="New" spokenLabel="New contact" onPress={() => setIsAdding(true)} />
      </View>
      <Row style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
        {VIEWS.map((option) => (
          <Pill key={option} label={option} active={option === view} onPress={() => setView(option)} />
        ))}
      </Row>
      {view === 'List' ? (
        <ContactList onOpenContact={setContactId} />
      ) : (
        <PipelineView onOpenContact={setContactId} />
      )}
      {isAdding && <NewContactSheet onClose={() => setIsAdding(false)} />}
      {contactId && <ContactSheet contactId={contactId} onClose={() => setContactId(null)} />}
    </View>
  );
}
