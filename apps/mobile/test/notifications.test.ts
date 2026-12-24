import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  createNotifier,
  requestNotificationPermission,
  sendLocalNotification,
} from '../src/lib/notifications';

const person = (id: string, nextFollowUpAt = '2026-01-01T00:00:00.000Z') => ({
  id,
  displayName: `Name ${id}`,
  nextFollowUpAt,
});

describe('createNotifier', () => {
  const setUp = () => {
    const send = jest.fn();
    return { send, notifier: createNotifier(send) };
  };

  it('says nothing about what was already there, and nothing twice', () => {
    const { send, notifier } = setUp();
    for (let poll = 0; poll < 3; poll += 1) {
      notifier.seeNeedsReply(12);
      notifier.seeDueFollowUps([person('a'), person('b')]);
      notifier.seeLatestBriefing('old');
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('announces more posts that need a reply, but not fewer', () => {
    const { send, notifier } = setUp();
    for (const count of [0, 1, 1, 3, 2, 2, 3]) notifier.seeNeedsReply(count);
    expect(send.mock.calls.map(([notice]) => notice)).toEqual([
      { title: 'New comments', body: '1 post needs a reply.' },
      { title: 'New comments', body: '3 posts need a reply.' },
      { title: 'New comments', body: '3 posts need a reply.' },
    ]);
  });

  it('announces each follow-up once, and the next one with the same person', () => {
    const { send, notifier } = setUp();
    notifier.seeDueFollowUps([person('a')]);
    notifier.seeDueFollowUps([person('b'), person('a')]);
    notifier.seeDueFollowUps([person('b'), person('a')]);
    notifier.seeDueFollowUps([]);
    notifier.seeDueFollowUps([person('a', '2026-02-01T00:00:00.000Z'), person('c')]);
    expect(send.mock.calls.map(([notice]) => notice)).toEqual([
      { title: 'Follow-up due', body: 'Name b' },
      { title: '2 follow-ups due', body: 'Name a, Name c' },
    ]);
  });

  it('announces a new briefing, also the very first', () => {
    const { send, notifier } = setUp();
    for (const id of [null, 'first', 'first', 'second']) notifier.seeLatestBriefing(id);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'New briefing' }));
  });

  it('never announces what happened while it was off', () => {
    const { send, notifier } = setUp();
    notifier.seeNeedsReply(1);
    notifier.seeDueFollowUps([person('a')]);
    notifier.seeLatestBriefing('old');
    notifier.reset();
    notifier.seeNeedsReply(9);
    notifier.seeDueFollowUps([person('a'), person('b')]);
    notifier.seeLatestBriefing('new');
    expect(send).not.toHaveBeenCalled();
    notifier.seeNeedsReply(10);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('notifications of the phone', () => {
  const notice = { title: 'Hello', body: 'World' };

  it('are shown at once', async () => {
    expect(await sendLocalNotification(notice)).toBe(true);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      content: notice,
      trigger: null,
    });
  });

  it('are left out without permission, which only the user can give', async () => {
    const refused = { granted: false } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(refused);
    expect(await sendLocalNotification(notice)).toBe(false);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(await requestNotificationPermission()).toBe(true);
    jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValueOnce(refused);
    expect(await requestNotificationPermission()).toBe(false);
  });

  it('work on Android, also in Expo Go, which cannot make a channel', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const refused = { granted: false } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;
    jest
      .mocked(Notifications.getPermissionsAsync)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce({ ...refused, granted: true });
    jest
      .mocked(Notifications.setNotificationChannelAsync)
      .mockRejectedValueOnce(new Error('java.lang.NullPointerException'));
    expect(await requestNotificationPermission()).toBe(true);
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
      'updates',
      expect.objectContaining({ name: 'Updates' }),
    );
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);

    expect(await sendLocalNotification(notice)).toBe(true);
    // Android uses another channel if there is none with this id.
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      content: notice,
      trigger: { channelId: 'updates' },
    });
  });

  it('do no harm where they do not work', async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockRejectedValue(new Error('Not supported'));
    expect(await sendLocalNotification(notice)).toBe(false);
    expect(await requestNotificationPermission()).toBe(false);
  });

  it('set up how they are shown only once', async () => {
    // As if the app had just been started. Comes last, because the tests above have loaded it already.
    jest.resetModules();
    const fresh = await import('../src/lib/notifications');
    const { setNotificationHandler } = await import('expo-notifications');
    expect(await fresh.requestNotificationPermission()).toBe(true);
    for (let sent = 0; sent < 3; sent += 1) expect(await fresh.sendLocalNotification(notice)).toBe(true);
    expect(setNotificationHandler).toHaveBeenCalledTimes(1);
    const [handler] = jest.mocked(setNotificationHandler).mock.calls[0] ?? [];
    expect(await handler?.handleNotification({} as never)).toMatchObject({ shouldShowBanner: true });
  });
});
