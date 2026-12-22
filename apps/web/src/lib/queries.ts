import type { CommentThread, FeedPost, Page } from '@social-crm/core';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { fetchAccounts, fetchComments, fetchFeed, sendReply, type FeedFilters } from './api-client';

const FEED_KEY = 'feed';
const commentsKey = (postId: string) => ['comments', postId];

export function useAccounts() {
  return useQuery({ queryKey: ['accounts'], queryFn: ({ signal }) => fetchAccounts(signal) });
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
    mutationFn: (body: string) =>
      sendReply(post.id, { connectedAccountId: post.connectedAccountId, body }),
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
