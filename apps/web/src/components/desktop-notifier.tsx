'use client';

import { useEffect } from 'react';
import { z } from 'zod';
import { SEEN_KEY, sendDesktopNotification, useNotificationsEnabled } from '../lib/desktop-bridge';
import { useDueFollowUps, useLatestBriefing, useNeedsReplyCount } from '../lib/queries';

const seenSchema = z.object({
  needsReplyCount: z.number().optional(),
  followUps: z.array(z.string()).optional(),
  briefingId: z.string().nullable().optional(),
});
type Seen = z.infer<typeof seenSchema>;

function readSeen(): Seen {
  try {
    return seenSchema.parse(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

/** Returns what was there before. `undefined` the first time, when nothing is news yet. */
function replaceSeen<Key extends keyof Seen>(key: Key, value: Seen[Key]): Seen[Key] {
  const seen = readSeen();
  sessionStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen, [key]: value }));
  return seen[key];
}

const notify = (title: string, body: string) => void sendDesktopNotification({ title, body });

function Watcher() {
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
  }, [needsReplyCount]);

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
  }, [dueFollowUps]);

  useEffect(() => {
    if (briefing === undefined) return;
    const id = briefing?.id ?? null;
    const before = replaceSeen('briefingId', id);
    if (before === undefined || id === null || id === before) return;
    notify('New briefing', 'Your new briefing is ready to read.');
  }, [briefing]);

  return null;
}

/** Shows news as notifications of the operating system. Does nothing in a browser. */
export function DesktopNotifier() {
  return useNotificationsEnabled() ? <Watcher /> : null;
}
