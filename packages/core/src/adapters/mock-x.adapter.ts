import type { ConnectedAccount, Platform } from '../types.js';
import { MockAdapter, type PostFixture } from './mock-base.js';

const MAYA = { handle: 'mayamakes', name: 'Maya Okafor' };
const DEV = { handle: 'devdispatch', name: 'Dev Dispatch' };

/** Deterministic stand-in for the X API v2. Makes no network calls. */
export class MockXAdapter extends MockAdapter {
  readonly platforms = ['x'] as const satisfies readonly Platform[];

  protected postUrl(_platform: Platform, authorHandle: string, postId: string): string {
    return `https://x.com/${authorHandle}/status/${postId}`;
  }

  protected fixturesFor(account: ConnectedAccount): readonly PostFixture[] {
    return [
      {
        key: 'owned_1',
        source: 'owned',
        author: 'self',
        mediaType: 'text',
        body: 'Shipping a small thing every day this month. Day 14.',
        minutesAgo: 30,
        likes: 210,
        comments: [
          {
            key: 'c1',
            author: MAYA,
            body: 'Day 14 already? What has been hardest?',
            minutesAfterPost: 4,
            replies: [
              { key: 'c1_r1', author: 'self', body: 'Stopping at small.', minutesAfterPost: 9 },
            ],
          },
        ],
      },
      {
        key: 'owned_2',
        source: 'owned',
        author: 'self',
        mediaType: 'video',
        body: 'Demo of yesterday’s build.',
        minutesAgo: 1_440,
        likes: 640,
      },
      {
        // Same timestamp as owned_2, to exercise tie-breaking.
        key: 'mention_1',
        source: 'mention',
        author: MAYA,
        mediaType: 'text',
        body: `Everyone should follow @${account.handle} this month`,
        minutesAgo: 1_440,
        likes: 75,
        comments: [{ key: 'c1', author: DEV, body: 'Seconded.', minutesAfterPost: 11 }],
      },
      {
        key: 'watchlist_1',
        source: 'watchlist',
        author: DEV,
        mediaType: 'image',
        body: 'What tools do creators wish existed? Collecting answers.',
        minutesAgo: 90,
        likes: 1_900,
        comments: [
          { key: 'c1', author: MAYA, body: 'One inbox for everything.', minutesAfterPost: 6 },
        ],
      },
    ];
  }
}
