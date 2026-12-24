import { act, fireEvent, screen, userEvent } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { AppState, type AppStateStatus } from 'react-native';
import { returnTracker } from '../src/lib/interaction-return';
import {
  installFakeApi,
  makeAccount,
  makeBriefing,
  makeComment,
  makeContact,
  makePost,
} from './fake-api';

export const instagram = makeAccount('instagram', 'insta.main');
export const x = makeAccount('x', 'x.main');
export const owned = makePost(instagram, 'ig_owned', 'owned', { unansweredCount: 1, commentCount: 1 });
const watchedOnX = makePost(x, '777', 'watchlist', { authorHandle: 'maya', authorDisplayName: 'Maya' });
export const watched = makePost(instagram, 'ig_watched', 'watchlist', { authorHandle: 'stranger' });
export const question = makeComment(owned, 'question');
export const maya = makeContact('Maya', {
  handles: [
    { platform: 'x', handle: 'maya' },
    { platform: 'linkedin', handle: 'maya-okafor' },
  ],
  pipelineTrack: 'brand',
  pipelineStage: 'pitched',
});
export const leo = makeContact('Leo', {
  nextFollowUpAt: '2026-01-10T09:00:00.000Z',
  nextFollowUpNote: 'Send the photos',
});

const data = {
  accounts: [instagram, x],
  posts: [owned, watchedOnX, watched],
  comments: [question],
  contacts: [maya, leo],
  briefings: [makeBriefing('today'), makeBriefing('yesterday')],
};

/** The whole app, with everything it stored and asked for left to the mocks. */
export async function openApp(tab = '/', options: Partial<typeof data> = {}) {
  returnTracker.clear();
  const api = installFakeApi({ ...data, ...options });
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener as (state: AppStateStatus) => void);
    return { remove: () => void listeners.delete(listener as (state: AppStateStatus) => void) };
  });
  await renderRouter('./app', { initialUrl: tab });
  /** Leaves the app and comes back to it. */
  const leaveAndReturn = () =>
    act(async () => {
      for (const state of ['background', 'active'] as const) {
        listeners.forEach((listener) => listener(state));
      }
    });
  return { api, user: userEvent.setup(), leaveAndReturn };
}
export const button = (name: string | RegExp) => screen.findByRole('button', { name });
/** Opens the comments of the post with this text. The buttons are in the order of the feed. */
export const openComments = async (user: ReturnType<typeof userEvent.setup>, body: string) => {
  await screen.findByText(body);
  const index = screen
    .getAllByText(/^Body of /)
    .findIndex((element) => element.props['children'] === body);
  const buttons = screen.getAllByRole('button', { name: /^Open comments/ });
  const target = buttons[index];
  if (!target) throw new Error(`No comments button for ${body}`);
  await user.press(target);
};

/** Changes a switch, as the phone would. */
export const flip = (toggle: Parameters<typeof fireEvent>[0], value: boolean) =>
  fireEvent(toggle, 'change', { nativeEvent: { value } });
