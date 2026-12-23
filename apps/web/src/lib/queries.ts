import type { CommentThread, ContactDetail, CrmContact, FeedPost, Page } from '@social-crm/core';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import {
  ApiError,
  createContact,
  deleteContact,
  fetchAccounts,
  fetchCapabilities,
  fetchComments,
  fetchContact,
  fetchContacts,
  fetchFeed,
  recordInteraction,
  sendReply,
  syncNow,
  updateContact,
  type ContactFilters,
  type ContactValues,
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
const CONTACTS_KEY = 'contacts';
const contactListKey = [CONTACTS_KEY, 'list'];
const contactKey = (contactId: string) => [CONTACTS_KEY, 'detail', contactId];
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
        [[FEED_KEY], ['comments'], ACCOUNTS_KEY, [CONTACTS_KEY]].map((queryKey) =>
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
      // The API counts the reply as an interaction with the author.
      if (post.contact) void queryClient.invalidateQueries({ queryKey: [CONTACTS_KEY] });
      onSent();
    },
  });
}

export function useContacts(filters: ContactFilters) {
  return useInfiniteQuery({
    queryKey: [...contactListKey, filters],
    queryFn: ({ pageParam, signal }) => fetchContacts(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // Keeps the list and the tag filters in place while the next search loads.
    placeholderData: keepPreviousData,
  });
}

export function useContact(contactId: string) {
  return useQuery({
    queryKey: contactKey(contactId),
    queryFn: ({ signal }) => fetchContact(contactId, signal),
  });
}

/** Shows a saved contact at once, then reloads everything that names or lists it. */
function contactSaved(queryClient: QueryClient, contact: CrmContact): void {
  queryClient.setQueryData<ContactDetail>(
    contactKey(contact.id),
    (detail) => detail && { ...detail, ...contact },
  );
  void queryClient.invalidateQueries({ queryKey: [CONTACTS_KEY] });
  void queryClient.invalidateQueries({ queryKey: [FEED_KEY] });
}

export function useCreateContact(onSaved: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: ContactValues) => createContact(values),
    onSuccess(contact) {
      contactSaved(queryClient, contact);
      onSaved();
    },
  });
}

export function useUpdateContact(contactId: string, onSaved: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: ContactValues) => updateContact(contactId, values),
    onSuccess(contact) {
      contactSaved(queryClient, contact);
      onSaved();
    },
  });
}

export function useRecordInteraction(contactId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => recordInteraction(contactId),
    onSuccess: (contact) => contactSaved(queryClient, contact),
  });
}

export function useDeleteContact(contactId: string, onDeleted: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => deleteContact(contactId),
    onSuccess() {
      onDeleted();
      queryClient.removeQueries({ queryKey: contactKey(contactId) });
      void queryClient.invalidateQueries({ queryKey: contactListKey });
      void queryClient.invalidateQueries({ queryKey: [FEED_KEY] });
    },
  });
}
