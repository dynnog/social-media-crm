import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  aiBriefingSchema,
  commentThreadSchema,
  connectedAccountSchema,
  contactDetailSchema,
  contactPageSchema,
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
  recordInteractionInputSchema,
  replyInputSchema,
  stableId,
  unifiedCommentSchema,
  unifiedPostSchema,
  updateContactInputSchema,
  type AiBriefing,
  type CommentThread,
  type ConnectedAccount,
  type ContactDetail,
  type ContactPage,
  type CrmContact,
  type FeedPage,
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
  lastInteractionAt: null,
  pipelineTrack: 'brand',
  pipelineStage: 'pitched',
  nextFollowUpAt: NOW,
  nextFollowUpNote: 'Send the rates',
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
  expectTypeOf<z.output<typeof feedPageSchema>>().toEqualTypeOf<FeedPage>();
  expectTypeOf<z.output<typeof commentThreadSchema>>().toEqualTypeOf<CommentThread>();
  expectTypeOf<z.output<typeof contactDetailSchema>>().toEqualTypeOf<ContactDetail>();
  expectTypeOf<z.output<typeof contactPageSchema>>().toEqualTypeOf<ContactPage>();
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
      const inFeed = { ...watchlist, commentCount: 0, metrics: null, contact: null };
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
    ['profile link as handle', { handles: [{ platform: 'x', handle: 'https://x.com/maya' }] }],
    ['blank handle', { handles: [{ platform: 'x', handle: ' @ ' }] }],
    ['missing user', { userId: undefined }],
  ])('rejects %s', (_name, change) => {
    expect(crmContactSchema.safeParse({ ...contact, ...change }).success).toBe(false);
  });

  it('normalizes handles', () => {
    expect(handleSchema.parse(' @Maya.Makes ')).toBe('maya.makes');
  });
});

describe('contact inputs', () => {
  const target = { userId: USER_ID, contactId: contact.id };

  it('normalizes and deduplicates handles and tags', () => {
    const input = createContactInputSchema.parse({
      userId: USER_ID,
      displayName: '  Maya  ',
      tags: [' VIP ', 'vip', 'Watchlist'],
      handles: [
        { platform: 'x', handle: '@Maya ' },
        { platform: 'x', handle: 'maya' },
        { platform: 'instagram', handle: 'maya' },
      ],
    });
    expect(input).toEqual({
      userId: USER_ID,
      displayName: 'Maya',
      notes: '',
      tags: ['vip', 'watchlist'],
      handles: [
        { platform: 'x', handle: 'maya' },
        { platform: 'instagram', handle: 'maya' },
      ],
    });
    expect(updateContactInputSchema.parse({ ...target, tags: ['A', 'a '] }).tags).toEqual(['a']);
  });

  it('leaves out of an update what was not given, instead of filling in defaults', () => {
    expect(updateContactInputSchema.parse({ ...target, notes: 'Hi' })).toEqual({
      ...target,
      notes: 'Hi',
    });
  });

  it('converts times to the form used everywhere else', () => {
    const at = (timestamp: string) =>
      recordInteractionInputSchema.parse({ ...target, timestamp }).timestamp;
    expect(at('2026-01-15T14:00:00+02:00')).toBe(NOW);
    expect(at('2026-01-15T12:00:00Z')).toBe(NOW);
    expect(() => at('yesterday')).toThrow();
    expect(() => at('2026-01-15T12:00:00')).toThrow();
    // Postgres cannot store the year 0.
    expect(() => at('0000-01-01T00:00:00Z')).toThrow();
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
    updateContactInputSchema,
    recordInteractionInputSchema,
    findContactByHandleInputSchema,
    listContactsInputSchema,
  ]) {
    expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({ type: 'object' });
  }
});

describe('pipeline and follow-up input', () => {
  const base = { userId: USER_ID, contactId: contact.id };

  it('normalizes the follow-up time and trims the note', () => {
    expect(
      updateContactInputSchema.parse({
        ...base,
        nextFollowUpAt: '2026-03-01T09:00:00+02:00',
        nextFollowUpNote: ' Send the rates ',
      }),
    ).toMatchObject({
      nextFollowUpAt: '2026-03-01T07:00:00.000Z',
      nextFollowUpNote: 'Send the rates',
    });
  });

  it.each([
    { pipelineTrack: 'sales' },
    { pipelineStage: 'closed' },
    { nextFollowUpAt: 'tomorrow' },
    { nextFollowUpNote: 'x'.repeat(1_001) },
  ])('rejects %j', (change) => {
    expect(updateContactInputSchema.safeParse({ ...base, ...change }).success).toBe(false);
  });
});
