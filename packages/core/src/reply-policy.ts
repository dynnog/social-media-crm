import type { FeedSourceType, ReplyCapability, UnifiedPost } from './types.js';

/**
 * The single source of truth for where replies can be sent from.
 *
 * Meta exposes watched accounts read-only, and X's self-serve API only accepts
 * replies to your own posts or to authors who mentioned or quoted you. So on
 * every platform a watchlist post has to be answered on the platform itself.
 */
export function replyCapabilityFor(source: FeedSourceType): ReplyCapability {
  return source === 'watchlist' ? 'deep_link_only' : 'inline_api';
}

/** Opens X's own composer as a reply, with the draft filled in if there is one. */
export function buildXReplyIntentUrl(platformPostId: string, draft = ''): string {
  const url = `https://x.com/intent/tweet?in_reply_to=${encodeURIComponent(platformPostId)}`;
  const text = draft.trim();
  // toWellFormed: encodeURIComponent throws on half of a surrogate pair.
  return text ? `${url}&text=${encodeURIComponent(text.toWellFormed())}` : url;
}

/** Where to answer a post by hand. Only X can receive the draft through the link. */
export function manualReplyUrl(
  post: Pick<UnifiedPost, 'platform' | 'platformPostId' | 'externalUrl'>,
  draft = '',
): string {
  return post.platform === 'x'
    ? buildXReplyIntentUrl(post.platformPostId, draft)
    : post.externalUrl;
}
