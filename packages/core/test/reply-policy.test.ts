import { describe, expect, it } from 'vitest';
import { buildXReplyIntentUrl, manualReplyUrl, replyCapabilityFor } from '../src/index.js';

it('allows inline replies everywhere except the watchlist', () => {
  expect(replyCapabilityFor('owned')).toBe('inline_api');
  expect(replyCapabilityFor('mention')).toBe('inline_api');
  expect(replyCapabilityFor('watchlist')).toBe('deep_link_only');
});

describe('buildXReplyIntentUrl', () => {
  it('omits the text when the draft is blank', () => {
    const url = 'https://x.com/intent/tweet?in_reply_to=123';
    expect(buildXReplyIntentUrl('123')).toBe(url);
    expect(buildXReplyIntentUrl('123', '  \n')).toBe(url);
  });

  it('encodes the draft', () => {
    expect(buildXReplyIntentUrl('123', 'Hi & bye')).toBe(
      'https://x.com/intent/tweet?in_reply_to=123&text=Hi%20%26%20bye',
    );
  });

  it.each(['50% off? #yes & more = +1', 'line one\nline two', 'café 🎉', '&in_reply_to=999'])(
    'round-trips %j without changing other parameters',
    (draft) => {
      const url = buildXReplyIntentUrl('123', draft);
      const params = Object.fromEntries(
        url
          .slice(url.indexOf('?') + 1)
          .split('&')
          .map((pair) => pair.split('=').map(decodeURIComponent) as [string, string]),
      );
      expect(params).toEqual({ in_reply_to: '123', text: draft });
    },
  );

  it('does not throw on half an emoji', () => {
    expect(() => buildXReplyIntentUrl('123', '\ud83c')).not.toThrow();
  });
});

it('sends manual replies to the composer on X and to the post elsewhere', () => {
  const post = { platformPostId: '123', externalUrl: 'https://example.com/p/123' };
  expect(manualReplyUrl({ ...post, platform: 'x' }, 'Hi')).toBe(buildXReplyIntentUrl('123', 'Hi'));
  expect(manualReplyUrl({ ...post, platform: 'instagram' }, 'Hi')).toBe(post.externalUrl);
});
