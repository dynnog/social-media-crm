import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const MAX_BODY_BYTES = 64 * 1024;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export interface McpHttpOptions {
  /** Called for every request, because none of them share any state. */
  createMcpServer: (userId: string) => McpServer;
  /** Whom the `Authorization` header of a request belongs to. `null` for nobody. */
  authenticate: (authorization: string | undefined) => Promise<string | null>;
  /** What to tell those without a valid token. */
  tokenHint?: string | undefined;
  /** Names of this server besides localhost, for example that of a tunnel. */
  allowedHosts?: readonly string[] | undefined;
  reportError?: ((error: unknown) => void) | undefined;
}

/** The lowercase name in a `Host` header, without the port. `null` if it is not valid. */
export function hostnameOf(host: string): string | null {
  // These would end the name, or be dropped from it, so the URL would hide them.
  if (/[\s/\\@?#]/.test(host)) return null;
  return URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : null;
}

function send(
  response: ServerResponse,
  status: number,
  body: object,
  headers: Record<string, string> = {},
): void {
  response
    .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
    .end(JSON.stringify(body));
}

/** In the form that MCP clients expect. */
const fail = (
  response: ServerResponse,
  status: number,
  message: string,
  headers?: Record<string, string>,
): void =>
  send(response, status, { jsonrpc: '2.0', error: { code: -32_000, message }, id: null }, headers);

/**
 * An HTTP server with MCP at `POST /mcp` and an open `GET /health`. It does not listen yet.
 *
 * It keeps no sessions, so every request stands for itself and a restart breaks nothing.
 */
export function createMcpHttpServer(options: McpHttpOptions): Server {
  const { reportError = () => {}, tokenHint = 'Send your token as a bearer token.' } = options;
  const allowedHosts = new Set([
    ...LOCAL_HOSTS,
    ...(options.allowedHosts ?? []).map((host) => host.toLowerCase()),
  ]);

  const isAllowedHost = (host: string | undefined): boolean => {
    const name = host === undefined ? null : hostnameOf(host);
    return name !== null && allowedHosts.has(name);
  };
  // Only browsers send an origin. A page elsewhere has no business here.
  const isAllowedOrigin = (origin: string | undefined): boolean => {
    if (origin === undefined) return true;
    if (!URL.canParse(origin)) return false;
    const url = new URL(origin);
    const isWebsite = url.protocol === 'http:' || url.protocol === 'https:';
    return isWebsite && url.origin === origin && allowedHosts.has(url.hostname);
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url?.split('?', 1)[0];
    // A malicious page can point its own domain at this machine. Its requests still carry
    // that domain as the host.
    if (!isAllowedHost(request.headers.host)) {
      return fail(response, 403, 'This host is not allowed. Add it to MCP_ALLOWED_HOSTS.');
    }
    if (!isAllowedOrigin(request.headers.origin)) {
      return fail(response, 403, 'This site may not use this server.');
    }
    if (path === '/health' && (request.method === 'GET' || request.method === 'HEAD')) {
      return send(response, 200, { status: 'ok' });
    }
    if (path !== '/mcp') return fail(response, 404, 'Not found. MCP is at /mcp.');
    const userId = await options.authenticate(request.headers.authorization);
    if (userId === null) {
      return fail(response, 401, tokenHint, { 'www-authenticate': 'Bearer' });
    }
    // GET and DELETE belong to sessions.
    if (request.method !== 'POST') {
      return fail(response, 405, 'Only POST is supported.', { allow: 'POST' });
    }

    const server = options.createMcpServer(userId);
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
      maxRequestBodySize: MAX_BODY_BYTES,
    });
    // Also closes the transport.
    response.once('close', () => void server.close().catch(reportError));
    await server.connect(transport);
    await transport.handleRequest(request, response);
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      reportError(error);
      if (response.headersSent) response.destroy();
      else fail(response, 500, 'Something went wrong on the server.');
    });
  });
}
