/** MCP for a program that starts this one and talks to it through stdin and stdout. */
import { Console } from 'node:console';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readStdioConfig } from './config.js';
import { abort, log, onShutdown, openCrm, reportError } from './startup.js';

// Any other text on stdout breaks the protocol, also if a library prints it.
globalThis.console = new Console(process.stderr);

try {
  const crm = await openCrm(readStdioConfig(process.env));
  const server = crm.createMcpServer(crm.localUserId);
  server.server.onerror = reportError;
  const shutdown = onShutdown(async () => {
    await server.close();
    await crm.close();
  });
  // The client is gone. Staying would keep the database from everyone else.
  process.stdin.once('end', shutdown).once('close', shutdown);
  await server.connect(new StdioServerTransport());
  log('Ready on stdio, read-only');
} catch (error) {
  abort(error);
}
