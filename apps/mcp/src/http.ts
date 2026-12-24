/** MCP over HTTP, for agents that connect to a URL. */
import { once } from 'node:events';
import { readHttpConfig } from './config.js';
import { createMcpHttpServer } from './http-server.js';
import { abort, log, onShutdown, openCrm, reportError } from './startup.js';

try {
  // Before anything is opened: without a strong token this must not start.
  const config = readHttpConfig(process.env);
  const { host, port, authToken, allowedHosts } = config;
  const crm = await openCrm(config);
  const server = createMcpHttpServer({
    createMcpServer: crm.createMcpServer,
    authenticate: crm.createAuthenticator(authToken),
    tokenHint:
      authToken === null
        ? 'Send a token from the settings of the app as a bearer token.'
        : 'Send the MCP_AUTH_TOKEN as a bearer token.',
    allowedHosts,
    reportError,
  });
  onShutdown(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await crm.close();
  });
  server.listen(port, host);
  await once(server, 'listening').catch(async (error: unknown) => {
    await crm.close();
    throw error;
  });
  log(`Ready at http://${host}:${port}/mcp, read-only`);
} catch (error) {
  abort(error);
}
