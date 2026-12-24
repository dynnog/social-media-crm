import {
  AVAILABLE_PLATFORMS,
  FEED_SOURCE_TYPES,
  PLATFORM_LABELS,
  SOURCE_LABELS,
  type FeedPost,
} from '@social-crm/core/client';
import { useState, type ReactNode } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
import { CommentSheet } from '../../src/components/comment-sheet';
import {
  contactFrom,
  ContactSheet,
  NewContactSheet,
} from '../../src/components/contact-detail-modal';
import { FeedCard } from '../../src/components/feed-card';
import { Button, EmptyState, ErrorState, Loading, Pill, styles, Txt } from '../../src/components/ui';
import type { FeedFilters } from '../../src/lib/api-client';
import { createDraft, useAccounts, useFeed, type Draft } from '../../src/lib/queries';

const NO_FILTERS: FeedFilters = {
  platform: null,
  feedSourceType: null,
  needsReply: null,
  sinceDays: null,
};
const RECENT_DAYS = 3;

function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      accessibilityLabel={label}
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
    >
      {children}
    </ScrollView>
  );
}

function FilterBar({
  filters,
  needsReplyCount,
  onChange,
}: {
  filters: FeedFilters;
  /** Under the other filters. `undefined` while it is loading. */
  needsReplyCount: number | undefined;
  onChange: (filters: FeedFilters) => void;
}) {
  const isTriaging = filters.needsReply !== null;
  const needsReplyLabel = ['Needs reply', needsReplyCount].filter((part) => part !== undefined).join(' ');
  return (
    <View style={{ gap: 8, paddingBottom: 10 }}>
      <FilterRow label="Show">
        <Pill
          label={needsReplyLabel}
          active={isTriaging}
          onPress={() =>
            onChange({
              ...filters,
              needsReply: isTriaging ? null : true,
              // Nothing on the watchlist can be answered here, so the two have no posts in common.
              feedSourceType: filters.feedSourceType === 'watchlist' ? null : filters.feedSourceType,
            })
          }
        />
        <Pill
          label={`Last ${RECENT_DAYS} days`}
          active={filters.sinceDays !== null}
          onPress={() =>
            onChange({ ...filters, sinceDays: filters.sinceDays === null ? RECENT_DAYS : null })
          }
        />
        {FEED_SOURCE_TYPES.map((source) => {
          const isActive = filters.feedSourceType === source;
          return (
            <Pill
              key={source}
              label={SOURCE_LABELS[source]}
              active={isActive}
              onPress={() =>
                onChange({
                  ...filters,
                  feedSourceType: isActive ? null : source,
                  needsReply: source === 'watchlist' && !isActive ? null : filters.needsReply,
                })
              }
            />
          );
        })}
      </FilterRow>
      <FilterRow label="Platform">
        <Pill
          label="All"
          spokenLabel="All platforms"
          active={filters.platform === null}
          onPress={() => onChange({ ...filters, platform: null })}
        />
        {AVAILABLE_PLATFORMS.map((platform) => (
          <Pill
            key={platform}
            label={PLATFORM_LABELS[platform]}
            active={filters.platform === platform}
            onPress={() => onChange({ ...filters, platform })}
          />
        ))}
      </FilterRow>
    </View>
  );
}

export default function FeedScreen() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const accounts = useAccounts();
  const feed = useFeed(filters);
  const [openPost, setOpenPost] = useState<FeedPost | null>(null);
  const [authorToSave, setAuthorToSave] = useState<FeedPost | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  // Kept per post, so closing the sheet loses neither the text nor the key that stops an
  // interrupted reply from being posted twice.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [emptyDraft] = useState(() => createDraft(''));

  const posts = feed.data?.pages.flatMap((page) => page.items) ?? [];
  const accountOf = (post: FeedPost) =>
    accounts.data?.find((account) => account.id === post.connectedAccountId);
  const isFiltered = Object.values(filters).some((filter) => filter !== null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = feed;

  return (
    <View style={styles.fill}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <Txt size="heading" bold accessibilityRole="header">
          Feed
        </Txt>
      </View>
      <FilterBar
        filters={filters}
        needsReplyCount={feed.data?.pages.at(-1)?.needsReplyCount}
        onChange={setFilters}
      />
      <FlatList
        testID="feed"
        data={posts}
        keyExtractor={(post) => post.id}
        contentContainerStyle={[styles.content, { paddingTop: 0 }]}
        // Only reloads what is stored. Asking the platforms costs money on X, so that is a
        // button in Settings.
        refreshing={feed.isRefetching && !isFetchingNextPage}
        onRefresh={() => void feed.refetch()}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // After a failed page, wait for the user instead of requesting it in a loop.
          if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void feed.fetchNextPage();
        }}
        renderItem={({ item }) => (
          <FeedCard
            post={item}
            accountHandle={accountOf(item)?.handle}
            onOpenComments={setOpenPost}
            onSaveAuthor={setAuthorToSave}
            onOpenContact={setContactId}
          />
        )}
        ListEmptyComponent={
          feed.isError ? (
            <ErrorState
              title="Couldn't load your feed"
              error={feed.error}
              onRetry={() => void Promise.all([feed.refetch(), accounts.refetch()])}
            />
          ) : feed.isPending ? (
            <Loading label="Loading posts" />
          ) : isFiltered ? (
            <EmptyState
              title={filters.needsReply ? "You're all caught up" : 'No posts match these filters'}
            >
              <Button label="Reset filters" onPress={() => setFilters(NO_FILTERS)} />
            </EmptyState>
          ) : (
            <EmptyState title="No posts yet">
              <Txt tone="muted">Sync in Settings to load posts from your accounts.</Txt>
            </EmptyState>
          )
        }
        ListFooterComponent={
          isFetchingNextPage ? (
            <Loading label="Loading more posts" />
          ) : isFetchNextPageError ? (
            <Button label="Couldn't load more. Try again" onPress={() => void feed.fetchNextPage()} />
          ) : undefined
        }
      />

      {openPost && (
        <CommentSheet
          key={openPost.id}
          post={openPost}
          account={accountOf(openPost)}
          draft={drafts[openPost.id] ?? emptyDraft}
          onDraftChange={(draft) => setDrafts((current) => ({ ...current, [openPost.id]: draft }))}
          onClose={() => setOpenPost(null)}
        />
      )}
      {authorToSave && (
        <NewContactSheet initial={contactFrom(authorToSave)} onClose={() => setAuthorToSave(null)} />
      )}
      {contactId && <ContactSheet contactId={contactId} onClose={() => setContactId(null)} />}
    </View>
  );
}
