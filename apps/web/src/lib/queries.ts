import type {
  AiBriefing,
  CommentThread,
  ContactDetail,
  ContactPage,
  CrmContact,
  FeedPost,
  Page,
  UnifiedComment,
} from '@social-crm/core';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  ApiError,
  completeFollowUp,
  createCheckout,
  createContact,
  createMcpToken,
  createPortal,
  deleteContact,
  fetchAccounts,
  fetchBilling,
  fetchBriefings,
  fetchCapabilities,
  fetchComments,
  fetchContact,
  fetchContacts,
  fetchFeed,
  fetchMcpConsent,
  fetchMcpTokens,
  fetchUsage,
  generateBriefing,
  importLinkedInCsv,
  importXFollowing,
  recordInteraction,
  repurposeContent,
  revokeMcpToken,
  sendReply,
  setFeedSelection,
  setMcpConsent,
  startLogin,
  syncNow,
  triagePost,
  updateContact,
  type ContactFilters,
  type ContactValues,
  type FeedFilters,
  type FeedSelection,
  type Purchase,
} from './api-client';

/** What the user is writing, and the key that identifies it as one reply. */
export interface Draft {
  text: string;
  /** The comment being answered. `null` to reply to the post itself. */
  replyTo: UnifiedComment | null;
  idempotencyKey: string;
}

/** Any change to the text or the target makes it a different reply, so it gets a new key. */
export const createDraft = (text: string, replyTo: UnifiedComment | null = null): Draft => ({
  text,
  replyTo,
  idempotencyKey: crypto.randomUUID(),
});

const FEED_KEY = 'feed';
const ACCOUNTS_KEY = ['accounts'];
const CONTACTS_KEY = 'contacts';
const contactListKey = [CONTACTS_KEY, 'list'];
const contactKey = (contactId: string) => [CONTACTS_KEY, 'detail', contactId];
const COMMENTS_KEY = 'comments';
const commentsKey = (postId: string) => [COMMENTS_KEY, postId];
const FEED_PAGE_SIZE = 10;
const CONTACTS_PAGE_SIZE = 25;
/** The most that the API gives at once. */
const DUE_FOLLOW_UPS_TO_WATCH = 100;
/** Enough to choose a recent post from. */
const OWN_POSTS_TO_OFFER = 50;
const BRIEFINGS_KEY = ['briefings'];
const USAGE_KEY = ['usage'];
const BILLING_KEY = ['billing'];
const MCP_TOKENS_KEY = ['mcp-tokens'];
const MCP_CONSENT_KEY = ['mcp-consent'];
/**
 * For what the desktop app notifies about. It reads only the CRM's own database. Slow,
 * because a sync reloads these at once: only what changes by itself has to wait.
 */
const WATCHED = {
  refetchInterval: 2 * 60_000,
  refetchIntervalInBackground: true,
  // Old numbers would make everything since then look new when the notifier starts again.
  gcTime: 0,
} as const;

export function useCapabilities() {
  return useQuery({
    queryKey: ['capabilities'],
    queryFn: ({ signal }) => fetchCapabilities(signal),
    staleTime: Infinity,
  });
}

/** How much of the limits is used up. Reload it after anything that counts towards one. */
export function useUsage() {
  return useQuery({ queryKey: USAGE_KEY, queryFn: ({ signal }) => fetchUsage(signal) });
}

export function useBilling() {
  return useQuery({ queryKey: BILLING_KEY, queryFn: ({ signal }) => fetchBilling(signal) });
}

/** Looks whether the plan has changed, and with it the limits. */
export function useRefreshBilling(): () => void {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: BILLING_KEY });
    void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
  }, [queryClient]);
}

const leaveFor = ({ url }: { url: string }) => window.location.assign(url);
/** These lead to a page of the payment provider or of a platform. */
export const useCheckout = () =>
  useMutation({ mutationFn: (purchase: Purchase) => createCheckout(purchase), onSuccess: leaveFor });
export const usePortal = () =>
  useMutation({ mutationFn: () => createPortal(), onSuccess: leaveFor });
export const useStartLogin = () => useMutation({ mutationFn: startLogin, onSuccess: leaveFor });

export function useMcpTokens() {
  return useQuery({ queryKey: MCP_TOKENS_KEY, queryFn: ({ signal }) => fetchMcpTokens(signal) });
}
export function useCreateMcpToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createMcpToken,
    // The token itself is in the result, which must not stay around once it was shown.
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: MCP_TOKENS_KEY }),
  });
}
export function useRevokeMcpToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: revokeMcpToken,
    onSettled: () => queryClient.invalidateQueries({ queryKey: MCP_TOKENS_KEY }),
  });
}

export function useMcpConsent() {
  return useQuery({ queryKey: MCP_CONSENT_KEY, queryFn: ({ signal }) => fetchMcpConsent(signal) });
}
export function useSetMcpConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: setMcpConsent,
    onSuccess: (consent) => queryClient.setQueryData(MCP_CONSENT_KEY, consent),
    onError: () => queryClient.invalidateQueries({ queryKey: MCP_CONSENT_KEY }),
  });
}

export function useSync() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncNow,
    // Also after a failure: part of the work may have been saved.
    onSettled: () =>
      Promise.all(
        [[FEED_KEY], [COMMENTS_KEY], ACCOUNTS_KEY, [CONTACTS_KEY], USAGE_KEY].map((queryKey) =>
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
    queryFn: ({ pageParam, signal }) => fetchFeed(filters, FEED_PAGE_SIZE, pageParam, signal),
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
 * Sends a reply from the account the post was fetched through. The thread and the feed
 * change only once the API confirms it, because a reply is public.
 */
export function useReply(post: FeedPost, onSent: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ text, replyTo, idempotencyKey }: Draft) =>
      sendReply(
        post.id,
        {
          connectedAccountId: post.connectedAccountId,
          parentCommentId: replyTo?.id ?? null,
          body: text.trim(),
        },
        idempotencyKey,
      ),
    onError(error) {
      // Shows the prompt to reconnect.
      if (error instanceof ApiError && error.code === 'AUTH_EXPIRED') {
        void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
      }
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }),
    // Defined here rather than in mutate(), so it still runs if the drawer has been closed.
    onSuccess(reply) {
      queryClient.setQueryData<InfiniteData<CommentThread>>(commentsKey(post.id), (thread) =>
        thread && {
          ...thread,
          pages: thread.pages.map((page, index) =>
            index === thread.pages.length - 1
              ? { ...page, items: [...page.items, { ...reply, contact: null }] }
              : page,
          ),
        },
      );
      void queryClient.invalidateQueries({ queryKey: commentsKey(post.id) });
      // Which comments still need a reply is up to the API.
      void queryClient.invalidateQueries({ queryKey: [FEED_KEY] });
      // The API counts the reply as an interaction with whoever was answered.
      void queryClient.invalidateQueries({ queryKey: [CONTACTS_KEY] });
      onSent();
    },
  });
}

/** Marks a post's comments as handled, so that it leaves "Needs reply". */
export function useTriage(postId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => triagePost(postId),
    onSuccess: () =>
      Promise.all(
        [[FEED_KEY], commentsKey(postId)].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

export function useContacts(filters: ContactFilters, pageSize = CONTACTS_PAGE_SIZE) {
  return useInfiniteQuery({
    queryKey: [...contactListKey, filters, pageSize],
    queryFn: ({ pageParam, signal }) => fetchContacts(filters, pageSize, pageParam, signal),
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
  queryClient.setQueriesData<InfiniteData<ContactPage>>({ queryKey: contactListKey }, (list) =>
    list && {
      ...list,
      pages: list.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => (item.id === contact.id ? contact : item)),
      })),
    },
  );
  for (const key of [CONTACTS_KEY, FEED_KEY, COMMENTS_KEY]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useCreateContact(onSaved: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: ContactValues) => createContact(values),
    onSuccess(contact) {
      contactSaved(queryClient, contact);
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      onSaved();
    },
  });
}

export function useUpdateContact(contactId: string, onSaved: () => void = () => {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: Partial<ContactValues>) => updateContact(contactId, values),
    onSuccess(contact) {
      contactSaved(queryClient, contact);
      onSaved();
    },
  });
}

/** Until everything that shows contacts has been loaded again. */
const reloadContacts = (queryClient: QueryClient) =>
  Promise.all(
    [CONTACTS_KEY, FEED_KEY, COMMENTS_KEY].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key] }),
    ),
  );

/** Stays pending until the new choice is shown, so that a switch does not jump back. */
export function useFeedSelection(onSaved: () => void = () => {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (selection: FeedSelection) => setFeedSelection(selection),
    async onSuccess() {
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      await reloadContacts(queryClient);
      onSaved();
    },
  });
}

export function useImportLinkedIn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => importLinkedInCsv(await file.text()),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }),
    onSuccess: () => reloadContacts(queryClient),
  });
}

export function useImportXFollowing() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: importXFollowing,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }),
    onSuccess: () => reloadContacts(queryClient),
    onError(error) {
      // Shows the prompt to reconnect.
      if (error instanceof ApiError && error.code === 'AUTH_EXPIRED') {
        void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
      }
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

export function useCompleteFollowUp(contactId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => completeFollowUp(contactId),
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
      for (const queryKey of [contactListKey, [FEED_KEY], [COMMENTS_KEY], USAGE_KEY]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useBriefings() {
  return useInfiniteQuery({
    queryKey: BRIEFINGS_KEY,
    queryFn: ({ pageParam, signal }) => fetchBriefings(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}

export function useGenerateBriefing(onGenerated: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: generateBriefing,
    // Also after a refusal, which may be news to this page.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }),
    onSuccess(briefing) {
      queryClient.setQueryData<InfiniteData<Page<AiBriefing>>>(BRIEFINGS_KEY, (list) => {
        const [first, ...rest] = list?.pages ?? [];
        return (
          list && first && {
            ...list,
            pages: [{ ...first, items: [briefing, ...first.items] }, ...rest],
          }
        );
      });
      void queryClient.invalidateQueries({ queryKey: BRIEFINGS_KEY });
      onGenerated();
    },
  });
}

/** The user's latest posts, to choose one to repurpose. */
export function useOwnPosts() {
  return useQuery({
    queryKey: [FEED_KEY, 'own'],
    queryFn: ({ signal }) =>
      fetchFeed({ feedSourceType: 'owned' }, OWN_POSTS_TO_OFFER, null, signal),
  });
}

/** How many posts need a reply, across all accounts. */
export function useNeedsReplyCount() {
  return useQuery({
    queryKey: [FEED_KEY, 'watched'],
    queryFn: async ({ signal }) => (await fetchFeed({}, 1, null, signal)).needsReplyCount,
    ...WATCHED,
  });
}

export function useDueFollowUps() {
  return useQuery({
    queryKey: [CONTACTS_KEY, 'watched'],
    queryFn: async ({ signal }) => {
      const filters = { search: '', tag: null, staleDays: null, pipelineTrack: null };
      const dueOnly = { ...filters, followUpDue: true as const };
      return (await fetchContacts(dueOnly, DUE_FOLLOW_UPS_TO_WATCH, null, signal)).items;
    },
    ...WATCHED,
  });
}

/** `null` if there is none yet. */
export function useLatestBriefing() {
  return useQuery({
    queryKey: [...BRIEFINGS_KEY, 'watched'],
    queryFn: async ({ signal }) => (await fetchBriefings(null, signal)).items[0] ?? null,
    ...WATCHED,
  });
}

export function useRepurpose() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: repurposeContent,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }),
  });
}
