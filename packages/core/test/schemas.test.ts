import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  aiBriefingSchema,
  commentThreadSchema,
  connectedAccountSchema,
  createContactInputSchema,
  crmContactSchema,
  feedPageSchema,
  findContactByHandleInputSchema,
  getContactInputSchema,
  handleSchema,
  listAccountsInputSchema,
  listCommentsInputSchema,
  listContactsInputSchema,
  listFeedInputSchema,
  MEDIA_TYPES,
  metricSnapshotSchema,
  replyInputSchema,
  stableId,
  unifiedCommentSchema,
  unifiedPostSchema,
  type AiBriefing,
  type CommentThread,
  type ConnectedAccount,
  type CrmContact,
  type FeedPost,
  type MetricSnapshot,
  type UnifiedComment,
  type UnifiedPost,
} from '../src/index.js';
import { USER_ID } from './fixtures.js';

const NOW = '2026-01-15T12:00:00.000Z';

const post: UnifiedPost = {
  id: stableId('post', 'a'),
  connectedAccountId: stableId('account', 'a'),
  platform: 'instagram',
  platformPostId: '1789',
  feedSourceType: 'owned',
  replyCapability: 'inline_api',
  externalUrl: 'https://www.instagram.com/p/1789/',
  mediaType: 'carousel',
  mediaUrls: ['https://media.example.com/1.jpg'],
  title: null,
  body: '',
  authorHandle: 'someone',
  authorDisplayName: 'Someone',
  publishedAt: NOW,
};

const comment: UnifiedComment = {
  id: stableId('comment', 'a'),
  postId: post.id,
  parentCommentId: null,
  platform: 'instagram',
  platformCommentId: 'c1',
  body: 'Nice',
  authorHandle: 'fan',
  authorDisplayName: 'Fan',
  isOwn: false,
  publishedAt: NOW,
};

const contact: CrmContact = {
  id: stableId('contact', 'a'),
  userId: USER_ID,
  displayName: 'Maya',
  notes: '',
  tags: ['brand'],
  handles: [{ platform: 'x', handle: 'maya' }],
  createdAt: NOW,
  updatedAt: NOW,
};

it('keeps every schema identical to its domain type', () => {
  expectTypeOf<z.output<typeof connectedAccountSchema>>().toEqualTypeOf<ConnectedAccount>();
  expectTypeOf<z.output<typeof crmContactSchema>>().toEqualTypeOf<CrmContact>();
  expectTypeOf<z.output<typeof unifiedPostSchema>>().toEqualTypeOf<UnifiedPost>();
  expectTypeOf<z.output<typeof unifiedCommentSchema>>().toEqualTypeOf<UnifiedComment>();
  expectTypeOf<z.output<typeof metricSnapshotSchema>>().toEqualTypeOf<MetricSnapshot>();
  expectTypeOf<z.output<typeof aiBriefingSchema>>().toEqualTypeOf<AiBriefing>();
  expectTypeOf<z.output<typeof feedPageSchema>['items'][number]>().toEqualTypeOf<FeedPost>();
  expectTypeOf<z.output<typeof commentThreadSchema>>().toEqualTypeOf<CommentThread>();
});

describe('UnifiedPost', () => {
  it('accepts a valid post unchanged', () => {
    expect(unifiedPostSchema.parse(post)).toEqual(post);
  });

  it.each(MEDIA_TYPES)('accepts media type %s', (mediaType) => {
    expect(unifiedPostSchema.safeParse({ ...post, mediaType }).success).toBe(true);
  });

  it.each(['youtube', 'twitch'] as const)('accepts a titled livestream from %s', (platform) => {
    const stream = { ...post, platform, mediaType: 'livestream', title: 'Live now' };
    expect(unifiedPostSchema.safeParse(stream).success).toBe(true);
  });

  it.each([
    ['unknown platform', { platform: 'myspace' }],
    ['unknown media type', { mediaType: 'hologram' }],
    ['unknown feed source', { feedSourceType: 'scraped' }],
    ['missing reply capability', { replyCapability: undefined }],
    ['missing external URL', { externalUrl: undefined }],
    ['script URL', { externalUrl: 'javascript:alert(1)' }],
    ['non-UUID id', { id: '1' }],
    ['local-time timestamp', { publishedAt: '2026-01-15T12:00:00.000+02:00' }],
    ['timestamp without milliseconds', { publishedAt: '2026-01-15T12:00:00Z' }],
  ])('rejects %s', (_name, change) => {
    expect(unifiedPostSchema.safeParse({ ...post, ...change }).success).toBe(false);
  });

  it.each(['instagram', 'facebook', 'threads', 'x'] as const)(
    'rejects an inline-replyable %s watchlist post',
    (platform) => {
      const watchlist = { ...post, platform, feedSourceType: 'watchlist' };
      expect(unifiedPostSchema.safeParse(watchlist).success).toBe(false);
      const inFeed = { ...watchlist, commentCount: 0, metrics: null };
      expect(feedPageSchema.safeParse({ items: [inFeed], nextCursor: null }).success).toBe(false);
      expect(
        unifiedPostSchema.safeParse({ ...watchlist, replyCapability: 'deep_link_only' }).success,
      ).toBe(true);
    },
  );
});

describe('UnifiedComment', () => {
  it('accepts top-level and nested comments', () => {
    expect(unifiedCommentSchema.parse(comment)).toEqual(comment);
    const nested = { ...comment, parentCommentId: stableId('comment', 'parent') };
    expect(unifiedCommentSchema.parse(nested)).toEqual(nested);
  });

  it.each([
    ['blank body', { body: '   ' }],
    ['missing post', { postId: undefined }],
    ['malformed parent', { parentCommentId: 'c0' }],
    ['non-boolean isOwn', { isOwn: 'yes' }],
  ])('rejects %s', (_name, change) => {
    expect(unifiedCommentSchema.safeParse({ ...comment, ...change }).success).toBe(false);
  });
});

describe('CrmContact', () => {
  it('accepts a contact known on several platforms', () => {
    const multi = {
      ...contact,
      handles: [...contact.handles, { platform: 'youtube', handle: 'mayatube' }],
    };
    expect(crmContactSchema.parse(multi)).toEqual(multi);
  });

  it.each([
    ['blank name', { displayName: ' ' }],
    ['blank tag', { tags: [''] }],
    ['handle on unknown platform', { handles: [{ platform: 'myspace', handle: 'maya' }] }],
    ['handle with spaces', { handles: [{ platform: 'x', handle: 'maya o' }] }],
    ['missing user', { userId: undefined }],
  ])('rejects %s', (_name, change) => {
    expect(crmContactSchema.safeParse({ ...contact, ...change }).success).toBe(false);
  });

  it('normalizes handles', () => {
    expect(handleSchema.parse(' @Maya.Makes ')).toBe('maya.makes');
  });
});

it('describes every service input as JSON Schema, as MCP tools require', () => {
  for (const schema of [
    listAccountsInputSchema,
    listFeedInputSchema,
    listCommentsInputSchema,
    replyInputSchema,
    createContactInputSchema,
    getContactInputSchema,
    findContactByHandleInputSchema,
    listContactsInputSchema,
  ]) {
    expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({ type: 'object' });
  }
});
