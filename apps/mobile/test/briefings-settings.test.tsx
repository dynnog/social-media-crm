import { act, screen, waitFor } from '@testing-library/react-native';
import { setStringAsync } from 'expo-clipboard';
import * as Notifications from 'expo-notifications';
import { apiError, makeUsage } from './fake-api';
import { button, flip, openApp, owned, x } from './open-app';

describe('briefings', () => {
  it('show the latest one, the history and a new one', async () => {
    const { api, user } = await openApp('/briefings');
    expect(await screen.findAllByText('Summary of today')).toHaveLength(2);
    const [, older] = screen.getAllByRole('button', { name: /^Briefing from/ });
    if (!older) throw new Error('No history');
    await user.press(older);
    expect(screen.getAllByText('Summary of yesterday')).toHaveLength(2);
    await user.press(await button('Generate briefing now'));
    expect(await screen.findAllByText('Summary of number 3')).toHaveLength(2);
    expect(api.to(/generate$/)).toHaveLength(1);
  });

  it('stop for today once the limit is reached', async () => {
    const { api, user } = await openApp('/briefings');
    expect(await button('Generate briefing now')).toBeEnabled();
    const usedUp = makeUsage({
      manualBriefings: { limit: 1, left: 0 },
      aiDrafts: { limit: 100, left: 0 },
    });
    api.intercept(/usage$/, () => Response.json(usedUp));
    api.intercept(/generate$/, () => apiError(429, 'QUOTA_EXCEEDED', 'One new briefing a day.'));
    await user.press(await button('Generate briefing now'));
    expect(await screen.findByText(/You can write another one tomorrow/)).toBeOnTheScreen();
    expect(screen.getByText('One new briefing a day.')).toBeOnTheScreen();
    expect(await button('Generate briefing now')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeOnTheScreen();

    await user.press(await button('Repurpose studio'));
    expect(await screen.findByText('0 of 100 AI drafts left this month.')).toBeOnTheScreen();
    await user.press(await button('Post: Choose'));
    await user.press(await button('Instagram: Body of ig_owned'));
    await user.press(await button('Draft for X'));
    expect(await button('Generate drafts')).toBeDisabled();
  });

  it('turn a post or a pasted text into drafts that can only be copied', async () => {
    const { api, user } = await openApp('/briefings');
    await user.press(await button('Repurpose studio'));
    expect(await button('Generate drafts')).toBeDisabled();
    await user.press(await button('Post: Choose'));
    await user.press(await button('Instagram: Body of ig_owned'));
    await user.press(await button('Draft for X'));
    await user.press(await button('Draft for Threads'));
    await user.press(await button('Generate drafts'));
    await user.press(await button('Copy X draft'));
    expect(setStringAsync).toHaveBeenCalledWith('Hook for x\n\nThe story\n\n#tag');
    expect(api.to(/repurpose$/)[0]?.body).toEqual({
      sourcePostId: owned.id,
      targetPlatforms: ['x', 'threads'],
    });

    await user.press(await button('Paste text'));
    await user.type(screen.getByLabelText('Title'), 'My video');
    await user.type(screen.getByLabelText('Transcript or text'), 'Hello everyone');
    await user.press(await button('Generate drafts'));
    await waitFor(() => expect(api.to(/repurpose$/)).toHaveLength(2));
    expect(api.to(/repurpose$/)[1]?.body).toEqual({
      title: 'My video',
      contentOrTranscript: 'Hello everyone',
      sourcePlatform: 'youtube',
      targetPlatforms: ['x', 'threads'],
    });
    // Nothing on this sheet publishes anything.
    const names = screen.getAllByRole('button').map((element) => element.props['accessibilityLabel']);
    expect(names.filter((name) => /\b(post it|publish|send|reply)\b/i.test(String(name)))).toEqual([]);
    expect(api.to(/replies$/)).toHaveLength(0);
  });
});

/** How often the app asks for news, and a moment for the answer. */
const ONE_POLL = 2 * 60_000 + 1_000;

describe('settings', () => {
  it('connect to another API with its token', async () => {
    const { api, user } = await openApp('/settings');
    expect(await screen.findByText('Connected')).toBeOnTheScreen();
    expect(screen.getByText('Mock mode')).toBeOnTheScreen();
    const address = screen.getByLabelText('API address');
    await user.clear(address);
    await user.type(address, '192.168.1.20:4000/api');
    await user.press(await button('Save and connect'));
    expect(await screen.findByText(/Enter only the address/)).toBeOnTheScreen();

    await user.clear(address);
    await user.type(address, '192.168.1.20:4000');
    const token = screen.getByLabelText('Mobile API token');
    expect(token).toHaveProp('secureTextEntry', true);
    await user.type(token, 'test-phone-0123456789-abcdefghijklm');
    api.intercept(/health$/, () => apiError(401, 'INVALID_TOKEN', 'Wrong token.'));
    await user.press(await button('Save and connect'));
    expect(await screen.findByText('Wrong token.')).toBeOnTheScreen();
    expect(screen.queryByText('Mock mode')).not.toBeOnTheScreen();
    expect(api.to(/health$/).at(-1)?.headers.get('authorization')).toBe(
      'Bearer test-phone-0123456789-abcdefghijklm',
    );
    expect(address).toHaveProp('value', 'http://192.168.1.20:4000');
  });

  it('show what X has cost, and whether too many accounts are watched', async () => {
    const { api, user } = await openApp('/settings');
    const usage = makeUsage();
    usage.x.accounts = [{ connectedAccountId: x.id, spentCents: 123, followingImported: false }];
    usage.x.watched = 30;
    api.intercept(/usage$/, () => Response.json(usage));
    await user.press(await button('Sync now'));
    expect(await screen.findByText(/on X: \$1\.23 of \$5\.00 spent this month/)).toBeOnTheScreen();
    expect(screen.getByText(/You chose 30 X accounts/)).toBeOnTheScreen();
  });

  it('sync when asked to', async () => {
    const { api, user } = await openApp('/settings');
    await user.press(await button('Sync now'));
    expect(await screen.findByText('2 new posts, 1 new comment.')).toBeOnTheScreen();
    expect(api.to(/sync$/)).toHaveLength(1);
  });

  it('turn notifications on and off, and never announce what was missed', async () => {
    const { api, leaveAndReturn } = await openApp('/settings');
    const change = (isOn: boolean) => flip(screen.getByLabelText('Notifications'), isOn);
    const isOn = (value: boolean) =>
      waitFor(() => expect(screen.getByLabelText('Notifications')).toHaveProp('value', value));
    // The router's test helper has replaced the timers, so time only passes here.
    const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    const shown = jest.mocked(Notifications.scheduleNotificationAsync);
    await screen.findByLabelText('Notifications');
    expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();

    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    await change(true);
    expect(await screen.findByText(/aren't allowed for this app/)).toBeOnTheScreen();
    await isOn(false);

    await change(true);
    await isOn(true);
    await wait(3 * ONE_POLL);
    expect(api.to(/briefings$/)).toHaveLength(4);
    expect(shown).not.toHaveBeenCalled();
    api.addBriefing('news');
    await wait(ONE_POLL);
    expect(shown.mock.calls.map(([{ content }]) => content.title)).toEqual(['New briefing']);

    await change(false);
    await isOn(false);
    api.addBriefing('missed');
    await wait(ONE_POLL);
    // Off means that nobody asks.
    expect(api.to(/briefings$/)).toHaveLength(5);
    await change(true);
    await isOn(true);
    await wait(ONE_POLL);
    expect(shown).toHaveBeenCalledTimes(1);

    // From here on, news is news again, also right after coming back to the app.
    api.addBriefing('more news');
    await wait(60_000);
    expect(shown).toHaveBeenCalledTimes(1);
    await leaveAndReturn();
    await wait(100);
    expect(shown).toHaveBeenCalledTimes(2);
  });
});

it('has four tabs', async () => {
  const { user } = await openApp();
  await screen.findByText('Body of ig_owned');
  for (const name of ['Contacts', 'Briefings', 'Settings', 'Feed']) {
    await user.press(await button(new RegExp(`^${name}, tab`)));
    expect(await screen.findByRole('header', { name })).toBeOnTheScreen();
  }
});
