import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Gate } from './access.js';
import { describeFailure } from './failure.js';
import type { CrmReader } from './reader.js';

const UNANSWERED_POSTS = 10;

export function registerResources(
  server: McpServer,
  hooks: { enter: Gate; reportError: (error: unknown) => void },
): void {
  const { enter, reportError } = hooks;
  function addResource(resource: {
    name: string;
    uri: string;
    title: string;
    description: string;
    /** Whether it only shows what needs a reply, which every plan includes. */
    isTriage?: boolean;
    read: (reader: CrmReader) => Promise<object>;
  }): void {
    const { name, uri, title, description, isTriage = false, read } = resource;
    const mimeType = 'application/json';
    server.registerResource(name, uri, { title, description, mimeType }, async () => {
      try {
        const { reader, notice } = await enter({ isTriage });
        const data = { ...(await read(reader)), ...notice };
        return { contents: [{ uri, mimeType, text: JSON.stringify(data) }] };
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
    read: (reader) => reader.latestBriefing(),
  });
  addResource({
    name: 'unanswered',
    uri: 'crm://triage/unanswered',
    title: 'Needs a reply',
    description: `How many posts need a reply, and the ${UNANSWERED_POSTS} newest with their unanswered comments.`,
    isTriage: true,
    read: (reader) => reader.unanswered(UNANSWERED_POSTS),
  });
  addResource({
    name: 'follow-ups-due',
    uri: 'crm://contacts/follow-ups-due',
    title: 'Follow-ups due',
    description: 'Contacts whose follow-up date has come, the longest due first.',
    read: (reader) => reader.followUpsDue(),
  });
}
