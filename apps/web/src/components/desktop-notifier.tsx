'use client';

import { useCallback, useEffect, useRef } from 'react';
import { z } from 'zod';
import {
  readStored,
  SEEN_KEY,
  sendDesktopNotification,
  store,
  useNotificationsEnabled,
} from '../lib/desktop-bridge';
import { useDueFollowUps, useLatestBriefing, useNeedsReplyCount } from '../lib/queries';

const seenSchema = z.object({
  needsReplyCount: z.number().optional(),
  followUps: z.array(z.string()).optional(),
  briefingId: z.string().nullable().optional(),
});
type Seen = z.infer<typeof seenSchema>;

function readSeen(): Seen {
  try {
    return seenSchema.parse(JSON.parse(readStored(() => sessionStorage, SEEN_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

/**
 * Remembers what has been seen, also after the page is loaded again if there is storage.
 * The function returns what was there before: `undefined` the first time, when nothing is
 * news yet.
 */
function useSeen() {
  const seen = useRef<Seen | null>(null);
  return useCallback(<Key extends keyof Seen>(key: Key, value: Seen[Key]): Seen[Key] => {
    const before = seen.current ?? readSeen();
    seen.current = { ...before, [key]: value };
    store(() => sessionStorage, SEEN_KEY, JSON.stringify(seen.current));
    return before[key];
  }, []);
}

const notify = (title: string, body: string) => void sendDesktopNotification({ title, body });

function Watcher() {
  const replaceSeen = useSeen();
  const { data: needsReplyCount } = useNeedsReplyCount();
  const { data: dueFollowUps } = useDueFollowUps();
  const { data: briefing } = useLatestBriefing();

  useEffect(() => {
    if (needsReplyCount === undefined) return;
    const before = replaceSeen('needsReplyCount', needsReplyCount);
    if (before === undefined || needsReplyCount <= before) return;
    notify(
      'New comments',
      needsReplyCount === 1 ? '1 post needs a reply.' : `${needsReplyCount} posts need a reply.`,
    );
  }, [needsReplyCount, replaceSeen]);

  useEffect(() => {
    if (!dueFollowUps) return;
    // With the time, so that the next follow-up with the same contact is a new one.
    const keyOf = (contact: (typeof dueFollowUps)[number]) =>
      `${contact.id} ${contact.nextFollowUpAt}`;
    const before = replaceSeen('followUps', dueFollowUps.map(keyOf));
    if (!before) return;
    const added = dueFollowUps.filter((contact) => !before.includes(keyOf(contact)));
    if (added.length === 0) return;
    notify(
      added.length === 1 ? 'Follow-up due' : `${added.length} follow-ups due`,
      added.map((contact) => contact.displayName).join(', '),
    );
  }, [dueFollowUps, replaceSeen]);

  useEffect(() => {
    if (briefing === undefined) return;
    const id = briefing?.id ?? null;
    const before = replaceSeen('briefingId', id);
    if (before === undefined || id === null || id === before) return;
    notify('New briefing', 'Your new briefing is ready to read.');
  }, [briefing, replaceSeen]);

  return null;
}

/** Shows news as notifications of the operating system. Does nothing in a browser. */
export function DesktopNotifier() {
  return useNotificationsEnabled() ? <Watcher /> : null;
}
