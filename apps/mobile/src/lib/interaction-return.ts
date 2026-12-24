import type { ContactSummary, Platform } from '@social-crm/core/client';
import { useSyncExternalStore } from 'react';
import type { AppStateStatus } from 'react-native';
import { openSocialDeepLink } from './deep-links';

/** Whom the user went to see on a social network. */
export interface Visit {
  platform: Platform;
  /** The post they may have answered. `null` for a visit to a profile. */
  postId: string | null;
  name: string;
  contact: Pick<ContactSummary, 'id' | 'displayName'> | null;
}

/**
 * Replies made elsewhere are invisible to this app, so it asks about them once the user
 * comes back. Only in memory: after a restart nobody remembers what the question was about.
 */
export function createReturnTracker() {
  let visit: Visit | null = null;
  let hasLeft = false;
  /** The visit to ask about, once the user is back. */
  let question: Visit | null = null;
  const listeners = new Set<() => void>();

  const ask = (next: Visit | null) => {
    if (question === next) return;
    question = next;
    for (const listener of listeners) listener();
  };

  return {
    /** Call before the link is opened, because the app can be left before that returns. */
    begin(next: Visit) {
      visit = next;
      hasLeft = false;
      ask(null);
    },
    changeAppState(state: AppStateStatus) {
      if (!visit) return;
      if (state !== 'active') {
        hasLeft = true;
      } else if (hasLeft) {
        ask(visit);
        visit = null;
      }
    },
    /** The user has answered, or the link did not open. */
    clear() {
      visit = null;
      hasLeft = false;
      ask(null);
    },
    getQuestion: () => question,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const returnTracker = createReturnTracker();

export const useReturnQuestion = (): Visit | null =>
  useSyncExternalStore(returnTracker.subscribe, returnTracker.getQuestion, returnTracker.getQuestion);

/** Opens a link after which the app asks whether the user was in touch. */
export async function visitSocial(url: string, visit: Visit): Promise<boolean> {
  returnTracker.begin(visit);
  const isOpen = await openSocialDeepLink(url);
  if (!isOpen) returnTracker.clear();
  return isOpen;
}
