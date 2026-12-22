import { ReplyNotSupportedError, type PostReplyRequest } from '../adapter.js';
import { ValidationError } from '../errors.js';
import {
  META_PLATFORMS,
  type ConnectedAccount,
  type FeedSourceType,
  type Platform,
  type ReplyCapability,
  type UnifiedComment,
} from '../types.js';
import { MockAdapter, type PostFixture } from './mock-base.js';

const MAYA = { handle: 'maya.makes', name: 'Maya Okafor' };
const LEO = { handle: 'leo.lens', name: 'Leo Lindqvist' };
const STUDIO = { handle: 'northlight.studio', name: 'Northlight Studio' };

/**
 * Deterministic stand-in for the Instagram Business/Creator, Facebook Page and
 * Threads APIs. Makes no network calls.
 */
export class MockMetaAdapter extends MockAdapter {
  readonly platforms = META_PLATFORMS;

  /**
   * Meta grants comment access through the account that owns or was mentioned in
   * the post, so no other connected account can send the reply.
   */
  override async postReply(
    account: ConnectedAccount,
    request: PostReplyRequest,
  ): Promise<UnifiedComment> {
    const { post } = request;
    if (account.platform === post.platform) {
      // Decided from the source, so a mislabelled watchlist post is refused too.
      if (this.replyCapabilityFor(post.feedSourceType) === 'deep_link_only') {
        throw new ReplyNotSupportedError(post.platform, post.externalUrl);
      }
      if (account.id !== post.connectedAccountId) {
        throw new ValidationError(
          `${post.platform} replies must come from the account the post was fetched through`,
        );
      }
    }
    return super.postReply(account, request);
  }

  protected replyCapabilityFor(source: FeedSourceType): ReplyCapability {
    return source === 'watchlist' ? 'deep_link_only' : 'inline_api';
  }

  protected postUrl(platform: Platform, authorHandle: string, postId: string): string {
    switch (platform) {
      case 'threads':
        return `https://www.threads.com/@${authorHandle}/post/${postId}`;
      case 'facebook':
        return `https://www.facebook.com/${authorHandle}/posts/${postId}`;
      default:
        return `https://www.instagram.com/p/${postId}/`;
    }
  }

  protected fixturesFor(account: ConnectedAccount): readonly PostFixture[] {
    const isThreads = account.platform === 'threads';
    return [
      {
        key: 'owned_1',
        source: 'owned',
        author: 'self',
        mediaType: isThreads ? 'text' : 'carousel',
        body: `Behind the scenes of this week's shoot. More from @${account.handle} soon.`,
        minutesAgo: 60,
        likes: 420,
        comments: [
          {
            key: 'c1',
            author: MAYA,
            body: 'The lighting in the second one is perfect. What did you use?',
            minutesAfterPost: 5,
            replies: [
              {
                key: 'c1_r1',
                author: 'self',
                body: 'One softbox and a window!',
                minutesAfterPost: 12,
                replies: [
                  { key: 'c1_r1_r1', author: MAYA, body: 'Stealing that.', minutesAfterPost: 15 },
                ],
              },
            ],
          },
          { key: 'c2', author: LEO, body: 'Would love a tutorial.', minutesAfterPost: 20 },
        ],
      },
      {
        key: 'owned_2',
        source: 'owned',
        author: 'self',
        mediaType: isThreads ? 'text' : 'short',
        body: 'Three editing shortcuts I use every day.',
        minutesAgo: 1_440,
        likes: 980,
        comments: [{ key: 'c1', author: LEO, body: 'Number two!', minutesAfterPost: 30 }],
      },
      {
        // Same timestamp as owned_2, to exercise tie-breaking.
        key: 'mention_1',
        source: 'mention',
        author: MAYA,
        mediaType: isThreads ? 'text' : 'image',
        body: `Learned this trick from @${account.handle}`,
        minutesAgo: 1_440,
        likes: 150,
        comments: [{ key: 'c1', author: LEO, body: 'Same here.', minutesAfterPost: 8 }],
      },
      {
        // No comments: Business Discovery returns a count, not the comments themselves.
        key: 'watchlist_1',
        source: 'watchlist',
        author: STUDIO,
        mediaType: isThreads ? 'text' : 'video',
        body: 'We are hiring a creator partner for spring.',
        minutesAgo: 180,
        likes: 3_200,
      },
      {
        key: 'watchlist_2',
        source: 'watchlist',
        author: STUDIO,
        mediaType: isThreads ? 'text' : 'image',
        body: 'New set, who dis.',
        minutesAgo: 2_880,
        likes: 2_100,
      },
    ];
  }
}
