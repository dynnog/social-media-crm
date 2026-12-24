import { describeBriefingsLeft } from '@social-crm/core/client';
import { useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { BriefingCard } from '../../src/components/briefing-card';
import { ContactSheet } from '../../src/components/contact-detail-modal';
import { RepurposeModal } from '../../src/components/repurpose-modal';
import { Button, EmptyState, ErrorState, Loading, Row, styles, Txt } from '../../src/components/ui';
import { formatTime } from '../../src/lib/labels';
import { useBriefings, useGenerateBriefing, useUsage } from '../../src/lib/queries';
import { useColors } from '../../src/lib/theme';

export default function BriefingsScreen() {
  const colors = useColors();
  const scroll = useRef<ScrollViewInstance>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const [isRepurposing, setIsRepurposing] = useState(false);
  const briefings = useBriefings();
  const usage = useUsage();
  const generate = useGenerateBriefing(() => setSelectedId(null));
  const limitNotice = usage.data ? describeBriefingsLeft(usage.data.manualBriefings) : null;

  const items = briefings.data?.pages.flatMap((page) => page.items) ?? [];
  const shown = items.find((briefing) => briefing.id === selectedId) ?? items[0];

  return (
    <View style={styles.fill}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={briefings.isRefetching}
            onRefresh={() => {
              void briefings.refetch();
              void usage.refetch();
            }}
          />
        }
      >
        <Txt size="heading" bold accessibilityRole="header">
          Briefings
        </Txt>
        <Row>
          <Button
            label={generate.isPending ? 'Writing…' : 'Generate briefing now'}
            variant="primary"
            disabled={generate.isPending || limitNotice !== null}
            onPress={() => generate.mutate()}
          />
          <Button label="Repurpose studio" onPress={() => setIsRepurposing(true)} />
        </Row>
        {limitNotice && !generate.isPending && <Txt tone="muted">{limitNotice}</Txt>}
        {generate.isPending && (
          <Txt tone="muted">Writing your briefing. This can take a minute or two.</Txt>
        )}
        {generate.isError && (
          <ErrorState
            title="Couldn't write a new briefing"
            error={generate.error}
            onRetry={limitNotice ? undefined : () => generate.mutate()}
          />
        )}

        {shown ? (
          <BriefingCard briefing={shown} onOpenContact={setContactId} />
        ) : briefings.isError ? (
          <ErrorState
            title="Couldn't load your briefings"
            error={briefings.error}
            onRetry={() => void briefings.refetch()}
          />
        ) : briefings.isPending ? (
          <Loading label="Loading briefings" />
        ) : (
          <EmptyState title="No briefings yet">
            <Txt tone="muted">
              Generate one to see what needs you today: comments, follow-ups and how your posts are
              doing.
            </Txt>
          </EmptyState>
        )}

        {shown && (
          <>
            <Txt size="title" bold accessibilityRole="header" style={{ marginTop: 8 }}>
              History
            </Txt>
            {items.map((briefing) => (
              <Pressable
                key={briefing.id}
                accessibilityRole="button"
                accessibilityLabel={`Briefing from ${formatTime(briefing.createdAt)}`}
                accessibilityState={{ selected: briefing.id === shown.id }}
                onPress={() => {
                  setSelectedId(briefing.id);
                  scroll.current?.scrollTo({ y: 0 });
                }}
                style={[
                  styles.card,
                  {
                    backgroundColor: colors.surface,
                    borderColor: briefing.id === shown.id ? colors.accent : colors.line,
                  },
                ]}
              >
                <Txt size="small" bold>
                  {formatTime(briefing.createdAt)}
                </Txt>
                <Txt size="small" tone="muted" numberOfLines={1}>
                  {briefing.content.summary}
                </Txt>
              </Pressable>
            ))}
            {briefings.hasNextPage && (
              <Button
                label={briefings.isFetchNextPageError ? "Couldn't load more. Try again" : 'Show older'}
                disabled={briefings.isFetchingNextPage}
                onPress={() => void briefings.fetchNextPage()}
              />
            )}
          </>
        )}
      </ScrollView>
      {isRepurposing && <RepurposeModal onClose={() => setIsRepurposing(false)} />}
      {contactId && <ContactSheet contactId={contactId} onClose={() => setContactId(null)} />}
    </View>
  );
}
