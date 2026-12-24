import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallLimiter } from './call-limiter.js';
import { describeFailure } from './failure.js';
import type { CrmReader } from './reader.js';

const UNANSWERED_POSTS = 10;

export function registerResources(
  server: McpServer,
  reader: CrmReader,
  hooks: { countCall: CallLimiter; reportError: (error: unknown) => void },
): void {
  const { countCall, reportError } = hooks;
  function addResource(resource: {
    name: string;
    uri: string;
    title: string;
    description: string;
    read: () => Promise<object>;
  }): void {
    const { name, uri, title, description, read } = resource;
    const mimeType = 'application/json';
    server.registerResource(name, uri, { title, description, mimeType }, async () => {
      try {
        countCall();
        return { contents: [{ uri, mimeType, text: JSON.stringify(await read()) }] };
      } catch (error) {
        // Its message is sent to the agent.
        throw new Error(describeFailure(error, reportError).message);
      }
    });
  }

  addResource({
    name: 'latest-briefing',
    uri: 'crm://briefing/latest',
    title: 'Latest AI briefing',
    description: 'The latest stored briefing with the facts behind it, or null if there is none.',
    read: () => reader.latestBriefing(),
  });
  addResource({
    name: 'unanswered',
    uri: 'crm://triage/unanswered',
    title: 'Needs a reply',
    description: `How many posts need a reply, and the ${UNANSWERED_POSTS} newest with their unanswered comments.`,
    read: () => reader.unanswered(UNANSWERED_POSTS),
  });
  addResource({
    name: 'follow-ups-due',
    uri: 'crm://contacts/follow-ups-due',
    title: 'Follow-ups due',
    description: 'Contacts whose follow-up date has come, the longest due first.',
    read: () => reader.followUpsDue(),
  });
}
