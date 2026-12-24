import { request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createBearerCheck } from '@social-crm/api/access-token';
import { openLocalDatabase, seedDatabase, type DatabaseConnection } from '@social-crm/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigError, readHttpConfig, readStdioConfig } from '../src/config.js';
import {
  createCallLimiter,
  createMcpHttpServer,
  createMcpServer,
  type CallLimiter,
} from '../src/index.js';
import { agreeToShare, createWatchedServices, manyCalls, USER } from './support.js';

const TOKEN = 'test-token-0123456789-abcdefghijklmnop';
const PUBLIC_HOST = 'crm.example.com';

let connection: DatabaseConnection;
let server: Server;
let port: number;
let countCall: CallLimiter;
let forbidden: ReturnType<typeof createWatchedServices>['forbidden'];
const makeServer = vi.fn();
const reportError = vi.fn();

beforeAll(async () => {
  connection = await openLocalDatabase();
  await seedDatabase(connection.db);
  await agreeToShare(connection);
  const watched = createWatchedServices(connection);
  countCall = manyCalls();
  forbidden = watched.forbidden;
  makeServer.mockImplementation((userId: string) =>
    createMcpServer({
      services: watched.services,
      userId,
      countCall: (...call) => countCall(...call),
    }),
  );
  const isToken = createBearerCheck(TOKEN);
  server = createMcpHttpServer({
    createMcpServer: makeServer,
    authenticate: async (header) => (isToken(header) ? USER.userId : null),
    allowedHosts: ['CRM.example.com'],
    reportError,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  ({ port } = server.address() as AddressInfo);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await connection.close();
});
afterEach(() => {
  for (const method of forbidden) expect(method).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  makeServer.mockClear();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};
const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

/** Not `fetch`, which does not let a caller choose the `Host` header. */
function send(
  method: string,
  path: string,
  headers: Record<string, string | undefined> = {},
  body: string | string[] = '',
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const given = Object.entries({ ...JSON_HEADERS, ...headers }).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    );
    const request = httpRequest(
      { host: '127.0.0.1', port, method, path, headers: Object.fromEntries(given) as Record<string, string> },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
        );
      },
    );
    request.on('error', reject);
    // Several parts are sent without a content-length.
    if (Array.isArray(body)) for (const part of body) request.write(part);
    request.end(Array.isArray(body) ? undefined : body);
  });
}
const post = (headers: Record<string, string | undefined> = {}, body: string | string[] = LIST_TOOLS) =>
  send('POST', '/mcp', { authorization: `Bearer ${TOKEN}`, ...headers }, body);

it('answers health checks without a token, and says nothing else', async () => {
  const { status, body } = await send('GET', '/health');
  expect(status).toBe(200);
  expect(JSON.parse(body)).toEqual({ status: 'ok' });
});

describe('authorization', () => {
  it.each([
    ['nothing', undefined],
    ['another scheme', `Basic ${TOKEN}`],
    ['no scheme', TOKEN],
    ['no token', 'Bearer '],
    ['a wrong token', `Bearer ${TOKEN.replace('p', 'q')}`],
    ['the start of the token', `Bearer ${TOKEN.slice(0, -1)}`],
    ['a longer token', `Bearer ${TOKEN}x`],
    ['two tokens', `Bearer x ${TOKEN}`],
    ['several spaces', `Bearer   ${TOKEN}`],
  ])('refuses %s', async (_name, authorization) => {
    const { status, headers, body } = await post({ authorization });
    expect(status).toBe(401);
    expect(headers['www-authenticate']).toBe('Bearer');
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: '2.0', id: null });
    expect(body).not.toContain(TOKEN.slice(0, 10));
    expect(body).not.toMatch(/\bat .*\.[jt]s/);
    // Before anything is made for the request.
    expect(makeServer).not.toHaveBeenCalled();
  });

  it('accepts the token, with the scheme in any case', async () => {
    expect((await post()).status).toBe(200);
    expect((await post({ authorization: `bearer ${TOKEN}` })).status).toBe(200);
  });

  it('protects every method', async () => {
    for (const method of ['GET', 'DELETE', 'PUT']) {
      expect((await send(method, '/mcp')).status).toBe(401);
      const { status, headers } = await send(method, '/mcp', { authorization: `Bearer ${TOKEN}` });
      expect(status).toBe(405);
      expect(headers.allow).toBe('POST');
    }
  });
});

describe('hosts and origins', () => {
  it.each(['localhost', 'LOCALHOST:4100', '127.0.0.1:1', '[::1]:4100', PUBLIC_HOST, `${PUBLIC_HOST}:443`])(
    'answers as %s',
    async (host) => {
      expect((await post({ host })).status).toBe(200);
    },
  );

  it.each([
    'evil.example',
    `${PUBLIC_HOST}.evil.example`,
    'localhost.evil.example',
    'x.localhost',
    '192.168.0.2',
    'a b',
    // Things that belong in other parts of a URL.
    'evil@localhost',
    '@localhost',
    'localhost/path',
    'localhost/',
    'localhost\\path',
    'localhost?x',
    'localhost?',
    'localhost#x',
    'local\thost',
  ])(
    'refuses to answer as %j, even with the token',
    async (host) => {
      for (const answer of [await post({ host }), await send('GET', '/health', { host })]) {
        expect(answer.status).toBe(403);
        expect(answer.body).not.toContain(TOKEN);
      }
      expect(makeServer).not.toHaveBeenCalled();
    },
  );

  it('refuses other sites in a browser', async () => {
    for (const origin of [
      'https://evil.example',
      'null',
      'javascript://localhost',
      'ftp://localhost',
      'http://localhost/path',
      'http://localhost/',
      'http://evil@localhost',
    ]) {
      expect((await post({ origin })).status, origin).toBe(403);
    }
    for (const origin of ['http://localhost:6274', `https://${PUBLIC_HOST}`]) {
      expect((await post({ origin })).status, origin).toBe(200);
    }
  });
});

describe('bad requests', () => {
  it('limits the size of a body, announced or not', async () => {
    const tooLong = 'x'.repeat(64 * 1024 + 1);
    expect((await post({}, tooLong)).status).toBe(413);
    expect((await post({}, [tooLong.slice(0, 40_000), tooLong.slice(40_000)])).status).toBe(413);
    const fits = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { pad: 'x'.repeat(60_000) } } });
    expect((await post({}, fits)).status).toBe(200);
  });

  it('survives what is not JSON-RPC', async () => {
    for (const body of ['', '{', '7', '{"hello":1}']) {
      const answer = await post({}, body);
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
    }
    expect((await post()).status).toBe(200);
  });

  it('has nothing at other paths', async () => {
    for (const path of ['/', '/mcp/', '/api/feed', '/.well-known/oauth-protected-resource']) {
      expect((await send('GET', path)).status).toBe(404);
    }
  });
});

it('serves the official client from start to finish', async () => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );
  expect(client.getServerVersion()?.name).toBe('social-media-crm');
  expect((await client.listTools()).tools).toHaveLength(8);
  const calls = await Promise.all([
    client.callTool({ name: 'get_unanswered_comments', arguments: { limit: 2 } }),
    client.callTool({ name: 'get_ai_briefing' }),
  ]);
  expect(calls[0].structuredContent).toMatchObject({
    items: [{ unansweredComments: expect.any(Array) as unknown }, {}],
  });
  expect(calls[1].structuredContent).toEqual({ briefing: null });
  const { contents } = await client.readResource({ uri: 'crm://contacts/follow-ups-due' });
  expect(JSON.stringify(contents)).toContain('Maya Okafor');
  await client.close();
});

it('has one limit of calls a day for all connections, and stays healthy beyond it', async () => {
  countCall = createCallLimiter({ maxPerDay: 2 });
  const ask = async () => {
    const params = { name: 'get_connected_accounts', arguments: {} };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params });
    const answer = await post({}, body);
    expect(answer.status).toBe(200);
    return JSON.parse(answer.body) as { result: { isError?: boolean; structuredContent: object } };
  };
  // Each request gets a server of its own.
  const results = await Promise.all([ask(), ask(), ask(), ask()]);
  expect(makeServer).toHaveBeenCalledTimes(4);
  expect(results.filter(({ result }) => result.isError)).toHaveLength(2);
  expect((await ask()).result.structuredContent).toMatchObject({
    error: { code: 'QUOTA_EXCEEDED', message: expect.stringContaining('Rate limit') as string },
  });
  // Those without the token do not use it up, and are not told about it.
  expect((await post({ authorization: undefined })).status).toBe(401);
  expect((await send('GET', '/health')).status).toBe(200);
  expect((await post()).status).toBe(200);
  countCall = manyCalls();
});

it('refuses the official client without the token', async () => {
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  await expect(client.connect(transport)).rejects.toThrow(/401|Unauthorized|bearer token/i);
});

describe('settings', () => {
  const valid = { MCP_AUTH_TOKEN: TOKEN };

  it('has safe defaults', () => {
    expect(readHttpConfig(valid)).toEqual({
      database: { kind: 'pglite', dataDir: expect.stringMatching(/\.data[\\/]pglite$/) as string },
      isMultiUser: false,
      allowPrivateNotes: false,
      maxCallsPerDay: 1_000,
      authToken: TOKEN,
      host: '127.0.0.1',
      port: 4_100,
      allowedHosts: [],
    });
  });

  it('reads the rest', () => {
    const config = readHttpConfig({
      ...valid,
      MCP_HOST: '0.0.0.0',
      MCP_PORT: '5000',
      MCP_ALLOWED_HOSTS: 'Crm.example.com, my-pc.tail1234.ts.net',
      MCP_ALLOW_PRIVATE_NOTES: 'true',
      MCP_MAX_CALLS_PER_DAY: '50',
      ADAPTER_MODE: 'live',
    });
    expect(config).toMatchObject({
      database: { dataDir: expect.stringMatching(/pglite-live$/) as string },
      allowPrivateNotes: true,
      maxCallsPerDay: 50,
      host: '0.0.0.0',
      port: 5_000,
      allowedHosts: ['Crm.example.com', 'my-pc.tail1234.ts.net'],
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', '  '],
    ['too short', TOKEN.slice(0, 31)],
    ['no secret at all', 'x'.repeat(40)],
    ['impossible to send', `${TOKEN} with spaces`],
  ])('refuses a token that is %s, without repeating it', (_name, token) => {
    const attempt = () => readHttpConfig({ MCP_AUTH_TOKEN: token });
    expect(attempt).toThrow(ConfigError);
    expect(attempt).toThrow(/MCP_AUTH_TOKEN/);
    if (token?.trim()) expect(attempt).not.toThrow(token);
  });

  it.each([
    ['MCP_PORT', '0'],
    ['MCP_ALLOWED_HOSTS', 'https://crm.example.com'],
    ['MCP_ALLOWED_HOSTS', 'crm.example.com:443'],
    ['MCP_ALLOWED_HOSTS', 'a.example,,b.example'],
    ['MCP_ALLOW_PRIVATE_NOTES', 'yes'],
    ['MCP_MAX_CALLS_PER_DAY', 'unlimited'],
    ['MCP_MAX_CALLS_PER_DAY', '-1'],
  ])('refuses %s=%s', (name, value) => {
    expect(() => readHttpConfig({ ...valid, [name]: value })).toThrow(name);
  });

  it('needs no token for stdio, and no secrets of the app for either', () => {
    expect(readStdioConfig({ ADAPTER_MODE: 'live', AI_PROVIDER: 'anthropic' })).toMatchObject({
      allowPrivateNotes: false,
    });
  });

  it('leaves tokens to the users where there are several', () => {
    const env = { AUTH_MODE: 'supabase' };
    expect(readHttpConfig(env)).toMatchObject({ isMultiUser: true, authToken: null });
    // One token, or one setting, for everybody's data.
    expect(() => readHttpConfig({ ...env, MCP_AUTH_TOKEN: TOKEN })).toThrow(/only for AUTH_MODE=local/);
    expect(() => readHttpConfig({ ...env, MCP_ALLOW_PRIVATE_NOTES: 'true' })).toThrow(/every user/);
    expect(() => readStdioConfig(env)).toThrow(/whose data/);
  });

  it('needs a connection that stays read-only', () => {
    const pooler = 'postgres://postgres.abc:SECRET@aws-0-eu.pooler.supabase.com:6543/postgres';
    const direct = 'postgres://postgres.abc:SECRET@aws-0-eu.pooler.supabase.com:5432/postgres';
    const attempt = () => readHttpConfig({ ...valid, DATABASE_URL: pooler });
    expect(attempt).toThrow(/DATABASE_DIRECT_URL/);
    expect(attempt).not.toThrow(/SECRET/);
    const env = { ...valid, DATABASE_URL: pooler, DATABASE_DIRECT_URL: direct };
    expect(readHttpConfig(env).database).toEqual({ kind: 'postgres', url: direct, schemaName: 'social_crm' });
  });
});
