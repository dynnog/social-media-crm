import { useEffect, useState } from 'react';
import { createNotifier, sendLocalNotification } from '../lib/notifications';
import { useDueFollowUps, useLatestBriefing, useNeedsReplyCount } from '../lib/queries';
import { useSettings } from '../lib/settings';

function Watcher() {
  // A new one each time they are turned on, so that nothing from before is announced.
  const [notifier] = useState(() => createNotifier(sendLocalNotification));
  const { data: needsReplyCount } = useNeedsReplyCount();
  const { data: dueFollowUps } = useDueFollowUps();
  const { data: briefing } = useLatestBriefing();

  useEffect(() => {
    if (needsReplyCount !== undefined) notifier.seeNeedsReply(needsReplyCount);
  }, [needsReplyCount, notifier]);
  useEffect(() => {
    if (dueFollowUps) notifier.seeDueFollowUps(dueFollowUps);
  }, [dueFollowUps, notifier]);
  useEffect(() => {
    if (briefing !== undefined) notifier.seeLatestBriefing(briefing?.id ?? null);
  }, [briefing, notifier]);

  return null;
}

/**
 * Asks the API every two minutes while the app is open, and at once when the user returns to
 * it. It cannot do so in the background, which would need a push service.
 */
export function MobileNotifier() {
  const { notificationsEnabled, baseUrl } = useSettings();
  // Another API has other news.
  return notificationsEnabled ? <Watcher key={baseUrl} /> : null;
}
