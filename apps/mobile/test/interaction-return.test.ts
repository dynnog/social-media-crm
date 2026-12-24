import { Linking } from 'react-native';
import {
  createReturnTracker,
  returnTracker,
  visitSocial,
  type Visit,
} from '../src/lib/interaction-return';

const visit = (name: string): Visit => ({ platform: 'x', postId: null, name, contact: null });
const maya = visit('Maya');

describe('the question after a visit', () => {
  it('is only asked after a link was opened and the user has come back', () => {
    const tracker = createReturnTracker();
    const listener = jest.fn();
    tracker.subscribe(listener);
    // Leaving and coming back without a link means nothing.
    for (const state of ['inactive', 'background', 'active'] as const) tracker.changeAppState(state);
    expect(tracker.getQuestion()).toBeNull();

    tracker.begin(maya);
    // Still here: the other app has not opened yet.
    tracker.changeAppState('active');
    expect(tracker.getQuestion()).toBeNull();
    tracker.changeAppState('inactive');
    tracker.changeAppState('background');
    expect(tracker.getQuestion()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    tracker.changeAppState('active');
    expect(tracker.getQuestion()).toBe(maya);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is asked once, whether it is answered or dismissed', () => {
    const tracker = createReturnTracker();
    tracker.begin(maya);
    tracker.changeAppState('background');
    tracker.changeAppState('active');
    // It stays until it is answered, also while the user is away again.
    tracker.changeAppState('background');
    tracker.changeAppState('active');
    expect(tracker.getQuestion()).toBe(maya);
    tracker.clear();
    expect(tracker.getQuestion()).toBeNull();
    tracker.changeAppState('background');
    tracker.changeAppState('active');
    expect(tracker.getQuestion()).toBeNull();
  });

  it('is about the last visit', () => {
    const tracker = createReturnTracker();
    tracker.begin(maya);
    tracker.changeAppState('background');
    tracker.changeAppState('active');
    const leo = visit('Leo');
    tracker.begin(leo);
    expect(tracker.getQuestion()).toBeNull();
    tracker.changeAppState('inactive');
    tracker.changeAppState('active');
    expect(tracker.getQuestion()).toBe(leo);
  });
});

describe('visitSocial', () => {
  const comeBack = () => {
    returnTracker.changeAppState('background');
    returnTracker.changeAppState('active');
    return returnTracker.getQuestion();
  };
  afterEach(() => returnTracker.clear());

  it('starts before the link is opened, because the app may be left at once', async () => {
    jest.spyOn(Linking, 'openURL').mockImplementation(async () => {
      expect(comeBack()).toBe(maya);
    });
    expect(await visitSocial('https://x.com/maya', maya)).toBe(true);
    expect(returnTracker.getQuestion()).toBe(maya);
  });

  it('asks nothing if the link was refused or did not open', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('No app'));
    expect(await visitSocial('https://evil.example/maya', maya)).toBe(false);
    expect(openURL).not.toHaveBeenCalled();
    expect(comeBack()).toBeNull();
    expect(await visitSocial('https://x.com/maya', maya)).toBe(false);
    expect(comeBack()).toBeNull();
  });
});
