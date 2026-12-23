import type { CommentThread, FeedPost, Page } from '@social-crm/core';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  ApiError,
  fetchAccounts,
  fetchCapabilities,
  fetchComments,
  fetchFeed,
  sendReply,
  syncNow,
  type FeedFilters,
} from './api-client';

/** Text the user is writing, and the key that identifies it as one reply. */
export interface Draft {
  text: string;
  idempotencyKey: string;
}

/** Any change to the text makes it a different reply, so it gets a new key. */
export const createDraft = (text: string): Draft => ({
  text,
  idempotencyKey: crypto.randomUUID(),
});

const FEED_KEY = 'feed';
const ACCOUNTS_KEY = ['accounts'];
const commentsKey = (postId: string) => ['comments', postId];

export function useCapabilities() {
  return useQuery({
    queryKey: ['capabilities'],
    queryFn: ({ signal }) => fetchCapabilities(signal),
    staleTime: Infinity,
  });
}

export function useSync() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncNow,
    // Also after a failure: part of the work may have been saved.
    onSettled: () =>
      Promise.all(
        [[FEED_KEY], ['comments'], ACCOUNTS_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

export function useAccounts() {
  return useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => fetchAccounts(signal) });
}

export function useFeed(filters: FeedFilters) {
  return useInfiniteQuery({
    queryKey: [FEED_KEY, filters],
    queryFn: ({ pageParam, signal }) => fetchFeed(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}

export function useComments(postId: string) {
  return useInfiniteQuery({
    queryKey: commentsKey(postId),
    queryFn: ({ pageParam, signal }) => fetchComments(postId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}

/**
 * Sends a reply from the account the post was fetched through. The thread and the
 * feed's count change only once the API confirms it, because a reply is public.
 */
export function useReply(post: FeedPost, onSent: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ text, idempotencyKey }: Draft) =>
      sendReply(
        post.id,
        { connectedAccountId: post.connectedAccountId, body: text.trim() },
        idempotencyKey,
      ),
    onError(error) {
      // Shows the prompt to reconnect.
      if (error instanceof ApiError && error.code === 'AUTH_EXPIRED') {
        void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
      }
    },
    // Defined here rather than in mutate(), so it still runs if the drawer has been closed.
    onSuccess(reply) {
      queryClient.setQueryData<InfiniteData<CommentThread>>(commentsKey(post.id), (thread) =>
        thread && {
          ...thread,
          pages: thread.pages.map((page, index) =>
            index === thread.pages.length - 1 ? { ...page, items: [...page.items, reply] } : page,
          ),
        },
      );
      queryClient.setQueriesData<InfiniteData<Page<FeedPost>>>({ queryKey: [FEED_KEY] }, (feed) =>
        feed && {
          ...feed,
          pages: feed.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.id === post.id ? { ...item, commentCount: item.commentCount + 1 } : item,
            ),
          })),
        },
      );
      void queryClient.invalidateQueries({ queryKey: commentsKey(post.id) });
      onSent();
    },
  });
}
