import {
  PIPELINE_STAGE_LABELS,
  PIPELINE_TRACK_LABELS,
  PIPELINE_TRACKS,
  stagesOf,
  type PipelineStage,
  type PipelineTrack,
} from '@social-crm/core/client';
import { useEffect, useState } from 'react';
import { FlatList } from 'react-native';
import { useContacts } from '../lib/queries';
import { ContactCard } from './contact-card';
import { ErrorState, Loading, Pill, Row, styles, Txt } from './ui';

const PAGE_SIZE = 100;

/** The contacts in one track, all of them or those at one stage. */
export function PipelineView({ onOpenContact }: { onOpenContact: (contactId: string) => void }) {
  const [track, setTrack] = useState<PipelineTrack>('lead');
  const [stage, setStage] = useState<PipelineStage | null>(null);
  const board = useContacts({ search: '', followUpDue: null, pipelineTrack: track }, PAGE_SIZE);

  // The numbers next to the stages are only right with everyone, so load every page.
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = board;
  const canLoadMore = hasNextPage && !isFetching && !isFetchNextPageError;
  useEffect(() => {
    if (canLoadMore) void fetchNextPage();
  }, [canLoadMore, fetchNextPage]);

  // While another track loads, `data` is still that of the previous one.
  const contacts = (board.isPlaceholderData ? [] : (board.data?.pages ?? [])).flatMap(
    (page) => page.items,
  );
  // Somebody who has just been moved to another track is still in the list until it reloads.
  const inTrack = contacts.filter((contact) => contact.pipelineTrack === track);
  const stages = stagesOf(track);
  const sorted = stages.flatMap((option) =>
    stage === null || stage === option
      ? inTrack.filter((contact) => contact.pipelineStage === option)
      : [],
  );
  const isLoading = !board.isError && (!board.data || board.isPlaceholderData);

  return (
    <FlatList
      data={sorted}
      keyExtractor={(contact) => contact.id}
      contentContainerStyle={styles.content}
      refreshing={board.isRefetching && !board.isPlaceholderData}
      onRefresh={() => void board.refetch()}
      renderItem={({ item }) => <ContactCard contact={item} isInPipeline onOpen={onOpenContact} />}
      ListHeaderComponent={
        <>
          <Row style={{ marginBottom: 10 }}>
            {PIPELINE_TRACKS.map((option) => (
              <Pill
                key={option}
                label={PIPELINE_TRACK_LABELS[option]}
                active={option === track}
                onPress={() => {
                  setTrack(option);
                  setStage(null);
                }}
              />
            ))}
          </Row>
          <Row>
            <Pill
              label={`All ${inTrack.length}`}
              spokenLabel={`All stages, ${inTrack.length}`}
              active={stage === null}
              onPress={() => setStage(null)}
            />
            {stages.map((option) => {
              const count = inTrack.filter((contact) => contact.pipelineStage === option).length;
              return (
                <Pill
                  key={option}
                  label={`${PIPELINE_STAGE_LABELS[option]} ${count}`}
                  active={option === stage}
                  onPress={() => setStage(option)}
                />
              );
            })}
          </Row>
          {board.isError && (
            <ErrorState
              title="Couldn't load everyone in this pipeline"
              error={board.error}
              onRetry={() => void (isFetchNextPageError ? fetchNextPage() : board.refetch())}
            />
          )}
        </>
      }
      ListEmptyComponent={
        isLoading ? (
          <Loading label="Loading pipeline" />
        ) : board.isError ? undefined : (
          <Txt tone="muted">
            {inTrack.length > 0
              ? 'Nobody is at this stage.'
              : 'Nobody is in this pipeline yet. Edit a contact and choose a pipeline to add them.'}
          </Txt>
        )
      }
    />
  );
}
