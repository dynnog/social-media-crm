import type {
  AiBriefing,
  CommentThread,
  ContactDetail,
  ContactPage,
  CrmContact,
  FeedPost,
  Page,
  UnifiedComment,
} from '@social-crm/core/client';
import {
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  ApiError,
  checkConnection,
  completeFollowUp,
  createContact,
  fetchAccounts,
  fetchBilling,
  fetchBriefings,
  fetchComments,
  fetchContact,
  fetchContacts,
  fetchFeed,
  fetchMcpConsent,
  fetchUsage,
  generateBriefing,
  recordInteraction,
  repurposeContent,
  sendReply,
  setFeedSelection,
  setMcpConsent,
  syncNow,
  triagePost,
  updateContact,
  type ContactFilters,
  type ContactValues,
  type FeedFilters,
  type FeedSelection,
} from './api-client';
import type { Visit } from './interaction-return';

/** What the user is writing, and the key that identifies it as one reply. */
export interface Draft {
  text: string;
  /** The comment being answered. `null` to reply to the post itself. */
  replyTo: UnifiedComment | null;
  idempotencyKey: string;
  /**
   * Set after sending it without learning whether it was published. Until the user has
   * decided what to do, it cannot be edited: that would make it a new reply, with a new
   * key, and could put a second one next to the first.
   * - `unconfirmed`: our API did not answer. It knows the key, so sending again is safe.
   * - `unknown`: the platform did not answer. Only the user can go and look.
   */
  doubt: 'unconfirmed' | 'unknown' | null;
}

/** Any change to the text or the target makes it a different reply, so it gets a new key. */
export const createDraft = (text: string, replyTo: UnifiedComment | null = null): Draft => ({
  text,
  replyTo,
  idempotencyKey: randomUUID(),
  doubt: null,
});

function doubtAbout(error: Error): Draft['doubt'] {
  if (!(error instanceof ApiError)) return 'unconfirmed';
  if (error.code === 'REPLY_OUTCOME_UNKNOWN') return 'unknown';
  // An outage, or an answer that makes no sense. Every other refusal means it is not published.
  return error.isOutage || error.code === 'BAD_RESPONSE' ? 'unconfirmed' : null;
}

const FEED_KEY = 'feed';
const COMMENTS_KEY = 'comments';
const CONTACTS_KEY = 'contacts';
const ACCOUNTS_KEY = ['accounts'];
const CONNECTION_KEY = ['connection'];
const BRIEFINGS_KEY = ['briefings'];
const USAGE_KEY = ['usage'];
const MCP_CONSENT_KEY = ['mcp-consent'];
const contactListKey = [CONTACTS_KEY, 'list'];
const contactKey = (contactId: string) => [CONTACTS_KEY, 'detail', contactId];
const commentsKey = (postId: string) => [COMMENTS_KEY, postId];
const FEED_PAGE_SIZE = 10;
const CONTACTS_PAGE_SIZE = 25;
/** The most that the API gives at once. */
const DUE_FOLLOW_UPS_TO_WATCH = 100;
/** Enough to choose a recent post from. */
const OWN_POSTS_TO_OFFER = 50;
/** For what the app notifies about. It reads only the CRM's own database. */
const WATCHED = {
  refetchInterval: 2 * 60_000,
  // Old numbers would make everything since then look new when the notifier starts again.
  gcTime: 0,
} as const;

export const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // One quiet retry for outages only; a rejected request will be rejected again.
        retry: (failures, error) => failures < 1 && error instanceof ApiError && error.isOutage,
        retryDelay: 300,
        // The API is on the local network, which does not need the internet.
        networkMode: 'always',
      },
      // Never retried: a reply or a briefing must not be asked for twice.
      mutations: { networkMode: 'always', retry: false },
    },
  });

function useInvalidate() {
  const queryClient = useQueryClient();
  return (...keys: readonly (readonly string[])[]) =>
    Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function useBilling() {
  return useQuery({ queryKey: ['billing'], queryFn: ({ signal }) => fetchBilling(signal) });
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

/** Whether the API can be reached, and what it is set up for. */
export function useConnection() {
  return useQuery({
    queryKey: CONNECTION_KEY,
    queryFn: ({ signal }) => checkConnection(signal),
  });
}

/** How much of the limits is used up. Reload it after anything that counts towards one. */
export function useUsage() {
  return useQuery({ queryKey: USAGE_KEY, queryFn: ({ signal }) => fetchUsage(signal) });
}

export function useSync() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: syncNow,
    // Also after a failure: part of the work may have been saved.
    onSettled: () => invalidate([FEED_KEY], [COMMENTS_KEY], ACCOUNTS_KEY, [CONTACTS_KEY], USAGE_KEY),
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

/** The user's latest posts, to choose one to repurpose. */
export function useOwnPosts() {
  return useQuery({
    queryKey: [FEED_KEY, 'own'],
    queryFn: ({ signal }) =>
      fetchFeed({ feedSourceType: 'owned' }, OWN_POSTS_TO_OFFER, null, signal),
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
export function useReply(
  post: FeedPost,
  callbacks: { onSent: () => void; onDoubt: (draft: Draft) => void },
) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidate();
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
    // Both defined here rather than in mutate(), so they still run if the sheet has been closed.
    onError(error, draft) {
      const doubt = doubtAbout(error);
      if (doubt) callbacks.onDoubt({ ...draft, doubt });
      if (error instanceof ApiError && error.code === 'AUTH_EXPIRED') void invalidate(ACCOUNTS_KEY);
    },
    onSettled: () => void invalidate(USAGE_KEY),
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
      // Which comments still need a reply is up to the API, and it counts the reply as an
      // interaction with whoever was answered.
      void invalidate(commentsKey(post.id), [FEED_KEY], [CONTACTS_KEY]);
      callbacks.onSent();
    },
  });
}

/** Marks a post's comments as handled, so that it leaves "Needs reply". */
export function useTriage(postId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => triagePost(postId),
    onSuccess: () => invalidate([FEED_KEY], commentsKey(postId)),
  });
}

export function useContacts(filters: ContactFilters, pageSize = CONTACTS_PAGE_SIZE) {
  return useInfiniteQuery({
    queryKey: [...contactListKey, filters, pageSize],
    queryFn: ({ pageParam, signal }) => fetchContacts(filters, pageSize, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // Keeps the list in place while the next search loads.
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
function useContactSaved() {
  const queryClient = useQueryClient();
  const invalidate = useInvalidate();
  return (contact: CrmContact) => {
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
    void invalidate([CONTACTS_KEY], [FEED_KEY], [COMMENTS_KEY]);
  };
}

export function useCreateContact(onSaved: () => void) {
  const contactSaved = useContactSaved();
  return useMutation({
    mutationFn: (values: ContactValues) => createContact(values),
    onSuccess(contact) {
      contactSaved(contact);
      onSaved();
    },
  });
}

export function useUpdateContact(contactId: string, onSaved: () => void = () => {}) {
  const contactSaved = useContactSaved();
  return useMutation({
    mutationFn: (values: Partial<ContactValues>) => updateContact(contactId, values),
    onSuccess(contact) {
      contactSaved(contact);
      onSaved();
    },
  });
}

/** Stays pending until the new choice is shown, so that a switch does not jump back. */
export function useFeedSelection() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (selection: FeedSelection) => setFeedSelection(selection),
    onSuccess: () => invalidate([CONTACTS_KEY], [FEED_KEY], [COMMENTS_KEY], USAGE_KEY),
  });
}

export function useRecordInteraction(contactId: string) {
  const contactSaved = useContactSaved();
  return useMutation({ mutationFn: () => recordInteraction(contactId), onSuccess: contactSaved });
}

/** Logs that the user was in touch, or without a contact, that the post is dealt with. */
export function useConfirmVisit(onSaved: () => void) {
  const contactSaved = useContactSaved();
  const invalidate = useInvalidate();
  return useMutation({
    async mutationFn({ contact, postId }: Visit) {
      if (contact) contactSaved(await recordInteraction(contact.id));
      else if (postId) {
        await triagePost(postId);
        void invalidate([FEED_KEY], commentsKey(postId));
      }
    },
    onSuccess: onSaved,
  });
}

export function useCompleteFollowUp(contactId: string) {
  const contactSaved = useContactSaved();
  return useMutation({ mutationFn: () => completeFollowUp(contactId), onSuccess: contactSaved });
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
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: generateBriefing,
    // Also after a refusal, which may be news to this screen.
    onSettled: () => void invalidate(USAGE_KEY),
    onSuccess(briefing) {
      queryClient.setQueryData<InfiniteData<Page<AiBriefing>>>(BRIEFINGS_KEY, (list) => {
        const [first, ...rest] = list?.pages ?? [];
        return (
          list && first && { ...list, pages: [{ ...first, items: [briefing, ...first.items] }, ...rest] }
        );
      });
      void invalidate(BRIEFINGS_KEY);
      onGenerated();
    },
  });
}

export function useRepurpose() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: repurposeContent,
    onSettled: () => void invalidate(USAGE_KEY),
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
      const dueOnly = { search: '', followUpDue: true, pipelineTrack: null } as const;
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
