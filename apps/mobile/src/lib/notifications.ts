import type { CrmContact } from '@social-crm/core/client';
import { Platform } from 'react-native';

const CHANNEL = 'updates';

export interface Notice {
  title: string;
  body: string;
}

/** The handler belongs to the whole app, so it is set once. */
let isHandlerSet = false;

/**
 * Loaded only when needed: some environments cannot even load it, and Expo Go warns about
 * remote notifications, which this app does not use. `null` where there are none.
 */
async function load() {
  if (Platform.OS === 'web') return null;
  try {
    const notifications = await import('expo-notifications');
    if (!isHandlerSet) {
      // Without this, nothing is shown while the app is open.
      notifications.setNotificationHandler({
        handleNotification: async () => ({
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: false,
          shouldSetBadge: false,
        }),
      });
      isHandlerSet = true;
    }
    return notifications;
  } catch {
    return null;
  }
}

/** Asks the user if necessary. Call only after they turned notifications on. */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    const notifications = await load();
    if (!notifications) return false;
    // Gives them a name in Android's settings, which is not worth failing for. Expo Go cannot
    // make a channel (https://github.com/expo/expo/issues/53907) and then uses its own.
    if (Platform.OS === 'android') {
      await notifications
        .setNotificationChannelAsync(CHANNEL, {
          name: 'Updates',
          importance: notifications.AndroidImportance.DEFAULT,
        })
        .catch(() => null);
    }
    const current = await notifications.getPermissionsAsync();
    return current.granted || (await notifications.requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Shows a notification now, also while the app is open. Returns whether that was possible. */
export async function sendLocalNotification(notice: Notice): Promise<boolean> {
  try {
    const notifications = await load();
    if (!notifications || !(await notifications.getPermissionsAsync()).granted) return false;
    await notifications.scheduleNotificationAsync({
      content: { title: notice.title, body: notice.body },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
    });
    return true;
  } catch {
    return false;
  }
}

type FollowUpContact = Pick<CrmContact, 'id' | 'displayName' | 'nextFollowUpAt'>;

/**
 * Finds what is new since the last look, by the same rules as `DesktopNotifier` in
 * `apps/web`. The first look at anything only notes what is there. After `reset()` it is the
 * first look again, so nothing from the time in between is announced.
 */
export function createNotifier(send: (notice: Notice) => unknown) {
  let needsReply: number | undefined;
  let followUps: ReadonlySet<string> | undefined;
  let briefingId: string | null | undefined;

  return {
    reset() {
      needsReply = undefined;
      followUps = undefined;
      briefingId = undefined;
    },
    /** How many posts need a reply. */
    seeNeedsReply(count: number) {
      const before = needsReply;
      needsReply = count;
      if (before === undefined || count <= before) return;
      send({
        title: 'New comments',
        body: count === 1 ? '1 post needs a reply.' : `${count} posts need a reply.`,
      });
    },
    seeDueFollowUps(contacts: readonly FollowUpContact[]) {
      // With the time, so that the next follow-up with the same contact is a new one.
      const keyOf = (contact: FollowUpContact) => `${contact.id} ${contact.nextFollowUpAt}`;
      const before = followUps;
      followUps = new Set(contacts.map(keyOf));
      if (!before) return;
      const added = contacts.filter((contact) => !before.has(keyOf(contact)));
      if (added.length === 0) return;
      send({
        title: added.length === 1 ? 'Follow-up due' : `${added.length} follow-ups due`,
        body: added.map((contact) => contact.displayName).join(', '),
      });
    },
    /** `null` if there is no briefing yet. */
    seeLatestBriefing(id: string | null) {
      const before = briefingId;
      briefingId = id;
      if (before === undefined || id === null || id === before) return;
      send({ title: 'New briefing', body: 'Your new briefing is ready to read.' });
    },
  };
}
