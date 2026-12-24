import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  feedSourceTypeSchema,
  pipelineStageSchema,
  pipelineTrackSchema,
  platformSchema,
} from '@social-crm/core';
import { z } from 'zod';
import type { CallLimiter } from './call-limiter.js';
import { describeFailure } from './failure.js';
import type { CrmReader } from './reader.js';

/** For every tool: they only read what is stored, so calling one twice changes nothing. */
const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const MAX_PAGE = 50;
const limit = (fallback: number, max: number) =>
  z.int().min(1).max(max).default(fallback).describe(`How many to return, ${max} at most`);
const cursor = z.string().optional().describe('nextCursor of the previous page');

const count = (amount: number, one: string, many = `${one}s`): string =>
  `${amount} ${amount === 1 ? one : many}`;
const only = <T>(value: T | undefined): T[] | undefined =>
  value === undefined ? undefined : [value];

/** One line for people, then the data as JSON for clients that only pass on text. */
const toResult = (data: Record<string, unknown>, summary: string): CallToolResult => ({
  content: [
    { type: 'text', text: summary },
    { type: 'text', text: JSON.stringify(data) },
  ],
  structuredContent: data,
});

export function registerTools(
  server: McpServer,
  reader: CrmReader,
  hooks: { countCall: CallLimiter; reportError: (error: unknown) => void },
): void {
  const { countCall, reportError } = hooks;
  /** The input is strict, so that a misspelled filter is an error and not ignored. */
  function addTool<Shape extends z.ZodRawShape, Data extends Record<string, unknown>>(tool: {
    name: string;
    title: string;
    description: string;
    input: Shape;
    read: (input: z.output<z.ZodObject<Shape, z.core.$strict>>) => Promise<Data>;
    summarize: (data: Data) => string;
  }): void {
    const inputSchema: z.ZodObject<Shape, z.core.$strict> = z.strictObject(tool.input);
    const call = async (input: unknown): Promise<CallToolResult> => {
      try {
        countCall();
        const data = await tool.read(inputSchema.parse(input));
        return toResult(data, tool.summarize(data));
      } catch (error) {
        const failure = describeFailure(error, reportError);
        return { ...toResult({ error: failure }, failure.message), isError: true };
      }
    };
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema,
        annotations: { title: tool.title, ...READ_ONLY },
      },
      call,
    );
  }

  const notesRule = reader.allowPrivateNotes
    ? "Includes the user's private notes."
    : "The user's private notes are left out and not searched.";

  addTool({
    name: 'get_master_feed',
    title: 'Get the feed',
    description:
      'Posts from all connected accounts, newest first: own posts, mentions and watched ' +
      'accounts. Filters combine. needsReplyCount is the total that need a reply under the ' +
      'other filters.',
    input: {
      platform: platformSchema.optional(),
      connectedAccountId: z.uuid().optional().describe('From get_connected_accounts'),
      feedSourceType: feedSourceTypeSchema
        .optional()
        .describe("owned: the user's posts. mention: posts that mention them. watchlist: watched accounts."),
      contactId: z.uuid().optional().describe('Only posts by this contact'),
      needsReply: z.boolean().optional().describe('Only posts with unanswered comments'),
      sinceDays: z
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe('Only posts from this many days up to now'),
      limit: limit(20, MAX_PAGE),
      cursor,
    },
    read: ({ platform, connectedAccountId, feedSourceType, ...input }) =>
      reader.feed({
        ...input,
        platforms: only(platform),
        connectedAccountIds: only(connectedAccountId),
        feedSourceTypes: only(feedSourceType),
      }),
    summarize: ({ items, needsReplyCount }) =>
      `${count(items.length, 'post')} on this page. ${needsReplyCount} in total ${needsReplyCount === 1 ? 'needs' : 'need'} a reply.`,
  });

  addTool({
    name: 'get_unanswered_comments',
    title: 'Get unanswered comments',
    description:
      'What to reply to: the newest posts with comments the user has not answered or marked ' +
      'as handled. Each has up to 20 of those comments, newest first, and who wrote them if ' +
      'they are a contact. To see more posts, page through get_master_feed with needsReply.',
    input: { limit: limit(10, 25) },
    read: (input) => reader.unanswered(input.limit),
    summarize: ({ items, needsReplyCount }) =>
      needsReplyCount === 0
        ? 'Nothing needs a reply.'
        : `${count(needsReplyCount, 'post needs', 'posts need')} a reply. Here ${items.length === 1 ? 'is' : 'are'} ${items.length}.`,
  });

  addTool({
    name: 'get_post_comments',
    title: 'Get the comments on a post',
    description:
      'The stored comments on one post, oldest first, with the contact behind each. isOwn ' +
      "marks the user's own replies, and parentCommentId what a comment answers.",
    input: { postId: z.uuid(), limit: limit(25, MAX_PAGE), cursor },
    read: (input) => reader.comments(input),
    summarize: ({ items, unansweredCount }) =>
      `${count(items.length, 'comment')} on this page. ${unansweredCount} on the post without an answer.`,
  });

  addTool({
    name: 'get_crm_contacts',
    title: 'Find contacts',
    description:
      'Contacts, newest first. With outOfTouchDays the longest neglected come first, with ' +
      `followUpDue the longest due. Filters combine. tags lists every tag in use. ${notesRule}`,
    input: {
      query: z.string().max(200).optional().describe('Part of a name or handle'),
      tag: z.string().optional(),
      pipelineTrack: pipelineTrackSchema.optional(),
      pipelineStage: pipelineStageSchema.optional().describe('Must belong to the track, if given'),
      followUpDue: z.boolean().optional().describe('Only contacts whose follow-up date has come'),
      outOfTouchDays: z
        .int()
        .min(1)
        .max(3_650)
        .optional()
        .describe('Only contacts without an interaction for this many days'),
      limit: limit(20, MAX_PAGE),
      cursor,
    },
    read: ({ query, outOfTouchDays, ...input }) =>
      reader.contacts({ ...input, search: query, staleDays: outOfTouchDays }),
    summarize: ({ items }) => `${count(items.length, 'contact')} on this page.`,
  });

  addTool({
    name: 'get_crm_contact',
    title: 'Get a contact',
    description:
      'One contact: handles, tags, pipeline, follow-up, last interaction and their latest ' +
      `posts. ${notesRule}`,
    input: { contactId: z.uuid() },
    read: ({ contactId }) => reader.contact(contactId),
    summarize: ({ contact }) => `${contact.displayName} is a contact.`,
  });

  addTool({
    name: 'get_post_performance',
    title: 'Get post performance',
    description:
      "How the user's latest posts (up to 3) did on each platform, compared with up to 20 " +
      'before them, and the numbers of their 10 newest posts. average is likes, shares and ' +
      'comments per post. New posts have had less time to collect them. Uses no AI.',
    input: {},
    read: () => reader.performance(),
    summarize: ({ platforms }) =>
      platforms.length === 0
        ? 'There is nothing to measure yet.'
        : `Performance on ${count(platforms.length, 'platform')}.`,
  });

  addTool({
    name: 'get_ai_briefing',
    title: 'Get the AI briefing',
    description:
      'The latest stored briefing, or null. content was written by an AI about the facts in ' +
      'context, and each note names its item there by ref. Never writes a new one: the user ' +
      'does that in the app.',
    input: {
      includeHistory: z.boolean().default(false).describe('Also return earlier briefings'),
      historyLimit: limit(5, 20),
    },
    read: ({ includeHistory, historyLimit }) =>
      includeHistory ? reader.briefingWithHistory(historyLimit) : reader.latestBriefing(),
    summarize: ({ briefing }) =>
      briefing ? `The latest briefing is from ${briefing.briefingDate}.` : 'There is no briefing yet.',
  });

  addTool({
    name: 'get_connected_accounts',
    title: 'Get connected accounts',
    description:
      "The user's social media accounts, whether each login still works, and when it was " +
      'last synced.',
    input: {},
    read: () => reader.accounts(),
    summarize: ({ items }) => `${count(items.length, 'connected account')}.`,
  });
}
