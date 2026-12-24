/** Several users on one MCP server: whose data, how much of it, and what of Meta's. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createServices, type Services } from '@social-crm/api';
import { bearerTokenOf } from '@social-crm/api/access-token';
import {
  createAdapterRegistry,
  isMetaPlatform,
  MCP_META_CONSENT_VERSION,
  NOT_IN_PIPELINE,
  stableId,
  type AddOnCounts,
  type PaidPlan,
  type Platform,
  type Repositories,
  type UnifiedPost,
} from '@social-crm/core';
import { createRepositories, openLocalDatabase, type DatabaseConnection } from '@social-crm/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCallLimiter, createMcpHttpServer, createMcpServer } from '../src/index.js';
import { openCrm } from '../src/startup.js';
import { NOW } from './support.js';

/** In everything that came from Meta, so that nothing of it can get through unnoticed. */
const CANARY = 'METACANARY';
const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY_MS).toISOString();
const credentials = { encryptedAccessToken: 'v1.a', encryptedRefreshToken: null, tokenExpiresAt: null };

/** Somebody with one account, post, comment and contact on every platform. */
async function addUser(repositories: Repositories, services: Services, name: string) {
  const { accounts, comments, contacts, posts, users } = repositories;
  const { id: userId } = await users.provision(stableId('user', name), inDays(14));
  const platforms: Platform[] = ['instagram', 'facebook', 'threads', 'x'];
  const postIds = new Map<Platform, string>();
  for (const [index, platform] of platforms.entries()) {
    const mark = isMetaPlatform(platform) ? CANARY : `open${name}`;
    const accountId = stableId('account', platform, name);
    const handle = `${mark}_me_${platform}`.toLowerCase();
    await accounts.connect(
      { id: accountId, userId, platform, platformAccountId: `${platform}-${name}`, handle, displayName: mark },
      credentials,
    );
    const post: UnifiedPost = {
      id: stableId('post', accountId, '1'),
      connectedAccountId: accountId,
      platform,
      platformPostId: `${mark}_1`,
      feedSourceType: 'owned',
      replyCapability: 'inline_api',
      externalUrl: `https://example.com/${mark}`,
      mediaType: 'text',
      mediaUrls: [],
      title: null,
      body: `${mark} post by ${name}`,
      authorHandle: `${mark}_fan`.toLowerCase(),
      authorDisplayName: mark,
      publishedAt: new Date(NOW.getTime() - (index + 1) * 3_600_000).toISOString(),
    };
    postIds.set(platform, post.id);
    await posts.saveMany(userId, [post]);
    await posts.saveMetrics(userId, [
      {
        id: stableId('metric', post.id, 'm'),
        connectedAccountId: accountId,
        postId: post.id,
        capturedAt: NOW.toISOString(),
        likes: 7_000 + index,
        comments: 1,
        shares: 1,
        views: 1,
        followers: null,
      },
    ]);
    await comments.saveMany(userId, [
      {
        id: stableId('comment', post.id, 'c'),
        postId: post.id,
        parentCommentId: null,
        platform,
        platformCommentId: `${mark}_c`,
        body: `${mark} comment`,
        authorHandle: `${mark}_fan`.toLowerCase(),
        authorDisplayName: mark,
        isOwn: false,
        publishedAt: post.publishedAt,
      },
    ]);
  }
  const contact = await contacts.create({
    userId,
    displayName: `Fan of ${name}`,
    notes: `Private about ${name}`,
    tags: ['vip'],
    handles: platforms.map((platform) => ({
      platform,
      handle: `${isMetaPlatform(platform) ? CANARY : `open${name}`}_fan`.toLowerCase(),
    })),
    ...NOT_IN_PIPELINE,
    nextFollowUpAt: inDays(-1),
    nextFollowUpNote: 'Call',
  });
  await services.briefings.generateBriefing({ userId });
  const { id: tokenId, token } = await services.mcpTokens.createToken({ userId, label: 'Agent' });
  return { name, userId, postIds, contactId: contact.id, tokenId, token };
}
type User = Awaited<ReturnType<typeof addUser>>;

let connection: DatabaseConnection;
let repositories: Repositories;
let services: Services;
let server: Server;
let url: URL;
let now: Date;
let ana: User;
let ben: User;

beforeAll(async () => {
  connection = await openLocalDatabase();
  repositories = createRepositories(connection.db);
  services = createServices({
    repositories,
    adapters: createAdapterRegistry([]),
    multiUser: {},
    now: () => now,
  });
  now = NOW;
  ana = await addUser(repositories, services, 'ana');
  ben = await addUser(repositories, services, 'ben');
  let countCall = createCallLimiter({ maxPerDay: 0, now: () => now });
  server = createMcpHttpServer({
    createMcpServer: (userId) => createMcpServer({ services, userId, countCall }),
    authenticate: async (authorization) =>
      services.mcpTokens.findOwner(bearerTokenOf(authorization) ?? ''),
  });
  resetCalls = () => {
    countCall = createCallLimiter({ maxPerDay: 0, now: () => now });
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await connection.close();
});
let resetCalls: () => void;
let clients: Client[] = [];
beforeEach(async () => {
  now = NOW;
  resetCalls();
  for (const { userId } of [ana, ben]) await consent(userId, false);
});
afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients = [];
});

const consent = (userId: string, granted: boolean) =>
  services.mcpAccess.setConsent(
    granted ? { userId, granted, version: MCP_META_CONSENT_VERSION } : { userId, granted },
  );

async function connect(token: string) {
  const client = new Client({ name: 'test', version: '1' });
  clients.push(client);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return {
    call: async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as CallToolResult & {
        structuredContent: Record<string, unknown>;
      },
    read: async (uri: string): Promise<string> => {
      const [content] = (await client.readResource({ uri })).contents;
      return content && 'text' in content ? String(content.text) : '';
    },
  };
}

/** Every way there is to ask for data, with everything that a user of the app could know. */
const everyCall = ({ postIds, contactId }: User): [string, Record<string, unknown>][] => [
  ['get_master_feed', {}],
  ['get_master_feed', { platform: 'instagram' }],
  ['get_master_feed', { platform: 'x' }],
  ['get_master_feed', { needsReply: true, limit: 1 }],
  ['get_master_feed', { contactId }],
  ['get_unanswered_comments', {}],
  ...[...postIds.values()].map((postId): [string, object] => ['get_post_comments', { postId }]),
  ['get_crm_contacts', {}],
  ['get_crm_contacts', { query: 'fan of' }],
  ['get_crm_contacts', { followUpDue: true }],
  ['get_crm_contact', { contactId }],
  ['get_post_performance', {}],
  ['get_ai_briefing', {}],
  ['get_ai_briefing', { includeHistory: true }],
  ['get_connected_accounts', {}],
].map(([name, args]) => [name as string, args as Record<string, unknown>]);
const RESOURCES = ['crm://briefing/latest', 'crm://triage/unanswered', 'crm://contacts/follow-ups-due'];

/** Without consent, asking for these has to fail. */
const metaPostIds = ({ postIds }: User): unknown[] =>
  [...postIds].flatMap(([platform, id]) => (isMetaPlatform(platform) ? [id] : []));

describe('without consent to share data from Meta', () => {
  it('gives agents nothing of it, by any tool or resource, and says so each time', async () => {
    const agent = await connect(ana.token);
    for (const [name, args] of everyCall(ana)) {
      const result = await agent.call(name, args);
      const label = `${name} ${JSON.stringify(args)}`;
      if (metaPostIds(ana).includes(args['postId'])) {
        expect(result.structuredContent, label).toMatchObject({ error: { code: 'NOT_FOUND' } });
        continue;
      }
      expect(result.isError, label).toBeFalsy();
      const text = JSON.stringify(result);
      expect(text.toUpperCase(), label).not.toContain(CANARY);
      // Not even its numbers.
      expect(text, label).not.toMatch(/700[012]/);
      expect(result.structuredContent, label).toMatchObject({
        metaDataExcluded: true,
        consentRequired: { platforms: ['instagram', 'facebook', 'threads'] },
      });
      expect(JSON.stringify(result.content[0]), label).toMatch(/has not agreed to share/);
    }
    for (const uri of RESOURCES) {
      const text = await agent.read(uri);
      expect(text.toUpperCase(), uri).not.toContain(CANARY);
      expect(JSON.parse(text), uri).toMatchObject({ metaDataExcluded: true });
    }
  });

  it('still gives them everything else', async () => {
    const agent = await connect(ana.token);
    const feed = await agent.call('get_master_feed');
    expect(feed.structuredContent).toMatchObject({ items: [{ platform: 'x' }], needsReplyCount: 1 });
    const unanswered = await agent.call('get_unanswered_comments');
    expect(unanswered.structuredContent).toMatchObject({
      needsReplyCount: 1,
      items: [{ unansweredComments: [{ body: 'openana comment' }] }],
    });
    const contact = await agent.call('get_crm_contact', { contactId: ana.contactId });
    expect(contact.structuredContent).toMatchObject({
      contact: { displayName: 'Fan of ana', handles: [{ platform: 'x' }], recentPosts: [{ platform: 'x' }] },
    });
    // One text about everything, so none of it, but the facts about people and X are there.
    const briefing = await agent.call('get_ai_briefing');
    expect(briefing.structuredContent).toMatchObject({
      briefing: {
        content: null,
        context: { followUps: { due: [{ nextFollowUpNote: 'Call' }] }, performance: [{ platform: 'x' }] },
      },
    });
  });

  it('does not let them find out about it by searching or asking', async () => {
    const agent = await connect(ana.token);
    const search = await agent.call('get_crm_contacts', { query: CANARY });
    expect(search.structuredContent).toMatchObject({ items: [] });
    const known = await agent.call('get_crm_contacts', { query: 'openana_fan' });
    expect(known.structuredContent['items']).toHaveLength(1);
    // Whether a post of theirs is on Meta, somebody else's or made up, the answer is the same.
    const answers = await Promise.all(
      [...metaPostIds(ana), ben.postIds.get('x'), stableId('post', 'made up')].map(async (postId) =>
        JSON.stringify(await agent.call('get_post_comments', { postId })).replaceAll(String(postId), 'ID'),
      ),
    );
    expect(answers).toHaveLength(5);
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain('No post found with id ID');
    const none = await agent.call('get_master_feed', { platform: 'facebook', needsReply: true });
    expect(none.structuredContent).toMatchObject({ items: [], needsReplyCount: 0, nextCursor: null });
  });
});

it('does not reveal an account on Meta that has nothing in it yet', async () => {
  const { accounts } = repositories;
  const { id: userId } = await repositories.users.provision(stableId('user', 'dora'), inDays(14));
  const syncedAt = inDays(-1);
  const id = stableId('account', 'instagram', 'dora');
  await accounts.connect(
    { id, userId, platform: 'instagram', platformAccountId: 'ig-dora', handle: 'dora', displayName: CANARY },
    credentials,
  );
  await repositories.syncStates.save(userId, id, { at: syncedAt, status: 'ok', errorCode: null, newestPostIds: {} });
  await services.briefings.generateBriefing({ userId });
  const { token } = await services.mcpTokens.createToken({ userId, label: 'Agent' });
  const agent = await connect(token);
  const latest = async () => [
    JSON.stringify(await agent.call('get_ai_briefing')),
    JSON.stringify(await agent.call('get_ai_briefing', { includeHistory: true })),
    await agent.read('crm://briefing/latest'),
  ];
  for (const text of await latest()) {
    // Nothing in it is about Meta, so the rest of the briefing is there.
    expect(text).toContain('All clear');
    expect(text).toContain('followUps');
    expect(text).not.toMatch(/accountCount|lastSyncedAt/);
    expect(text).not.toContain(syncedAt);
    expect(text).not.toContain(CANARY);
  }
  await consent(userId, true);
  for (const text of await latest()) {
    expect(text).toContain('accountCount');
    expect(text).toContain(syncedAt);
  }
});

it('follows consent at once, during the same connection, and for each user alone', async () => {
  const [anas, bens] = [await connect(ana.token), await connect(ben.token)];
  await consent(ana.userId, true);
  for (const [name, args] of everyCall(ana)) {
    const result = await anas.call(name, args);
    expect(result.structuredContent, name).not.toHaveProperty('metaDataExcluded');
    expect(result.structuredContent, name).not.toHaveProperty('consentRequired');
  }
  const feed = await anas.call('get_master_feed');
  expect(feed.structuredContent).toMatchObject({ needsReplyCount: 4, items: [{}, {}, {}, {}] });
  expect(JSON.stringify(feed)).toContain(CANARY);
  expect((await anas.call('get_ai_briefing')).structuredContent).toMatchObject({
    briefing: { content: { summary: expect.any(String) as string } },
  });
  expect(JSON.stringify(await bens.call('get_master_feed'))).not.toContain(CANARY);

  await consent(ana.userId, false);
  const after = await anas.call('get_master_feed');
  expect(JSON.stringify(after)).not.toContain(CANARY);
  expect(after.structuredContent).toMatchObject({ metaDataExcluded: true });
});

describe('tokens', () => {
  it('open the data of their owner and nobody else', async () => {
    for (const user of [ana, ben]) await consent(user.userId, true);
    const agent = await connect(ben.token);
    const text = JSON.stringify(
      await Promise.all(everyCall(ben).map(([name, args]) => agent.call(name, args))),
    );
    expect(text).toContain('post by ben');
    for (const id of [ana.userId, ana.contactId, ...ana.postIds.values(), 'by ana', 'Fan of ana']) {
      expect(text).not.toContain(id);
    }
    // With an id of Ana's, it is as if there were nothing.
    for (const [name, args] of [
      ['get_crm_contact', { contactId: ana.contactId }],
      ['get_post_comments', { postId: ana.postIds.get('x') }],
      ['get_post_comments', { postId: ana.postIds.get('instagram') }],
    ] as const) {
      expect((await agent.call(name, args)).structuredContent).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    const foreign = await agent.call('get_master_feed', {
      connectedAccountId: stableId('account', 'x', 'ana'),
    });
    expect(foreign.structuredContent).toMatchObject({ items: [] });
  });

  it('never show private notes', async () => {
    const agent = await connect(ana.token);
    const contact = await agent.call('get_crm_contact', { contactId: ana.contactId });
    expect(JSON.stringify(contact)).not.toContain('Private about');
  });

  it('stop working the moment they are revoked', async () => {
    const { id, token } = await services.mcpTokens.createToken({ userId: ana.userId, label: 'Lost' });
    const agent = await connect(token);
    expect((await agent.call('get_connected_accounts')).isError).toBeFalsy();
    await services.mcpTokens.revokeToken({ userId: ana.userId, tokenId: id });
    await expect(agent.call('get_connected_accounts')).rejects.toThrow(/bearer token|401/);
    await expect(connect(token)).rejects.toThrow();
  });

  it.each(['', 'ucrm_mcp_', `ucrm_mcp_${'a'.repeat(43)}`, 'a'.repeat(64)])('refuses %j', async (token) => {
    await expect(connect(token)).rejects.toThrow();
  });
});

describe('plans', () => {
  const EMPTY: AddOnCounts = { x_pack: 0, extra_whatsapp: 0 };
  let events = 0;
  const subscribe = (plan: PaidPlan, status: 'active' | 'canceled' = 'active') =>
    repositories.billing.handleEvent(
      { id: `evt_${(events += 1)}`, type: 'x' },
      {
        userId: ana.userId,
        customerId: 'cus_ana',
        observedAt: new Date(NOW.getTime() + events).toISOString(),
        subscription: { id: 'sub_ana', status, plan, interval: 'month', addOns: EMPTY, currentPeriodEnd: null, cancelsAt: null },
      },
    );

  it('show agents only what needs a reply once the trial is over', async () => {
    await consent(ana.userId, true);
    const agent = await connect(ana.token);
    now = new Date(inDays(15));
    for (const [name, args] of everyCall(ana)) {
      const result = await agent.call(name, args);
      if (name === 'get_unanswered_comments') {
        expect(result.structuredContent).toMatchObject({ needsReplyCount: 4 });
        continue;
      }
      expect(result.isError, name).toBe(true);
      // Nothing but the reason, and what would help.
      expect(result.structuredContent).toEqual({
        error: {
          code: 'PLAN_LIMIT_REACHED',
          message: expect.stringContaining('unanswered comments') as string,
          upgradeTo: ['creator', 'business'],
        },
      });
    }
    expect(JSON.parse(await agent.read('crm://triage/unanswered'))).toMatchObject({ needsReplyCount: 4 });
    await expect(agent.read('crm://briefing/latest')).rejects.toThrow(/unanswered comments/);
    await expect(agent.read('crm://contacts/follow-ups-due')).rejects.toThrow(/unanswered comments/);

    // Consent counts there too.
    await consent(ana.userId, false);
    const triage = await agent.call('get_unanswered_comments');
    expect(JSON.stringify(triage)).not.toContain(CANARY);
    expect(triage.structuredContent).toMatchObject({ metaDataExcluded: true, needsReplyCount: 1 });
  });

  it.each(['creator', 'business'] as const)('show them everything on %s', async (plan) => {
    await consent(ana.userId, true);
    now = new Date(inDays(15));
    await subscribe(plan);
    const agent = await connect(ana.token);
    for (const [name, args] of everyCall(ana)) {
      expect((await agent.call(name, args)).isError, name).toBeFalsy();
    }
    await subscribe(plan, 'canceled');
    expect((await agent.call('get_master_feed')).isError).toBe(true);
  });

  it('have their own number of calls, which nobody else can use up', async () => {
    now = new Date(inDays(15));
    const [anas, bens] = [await connect(ana.token), await connect(ben.token)];
    const results = await Promise.all(
      Array.from({ length: 52 }, () => anas.call('get_unanswered_comments')),
    );
    const refused = results.filter(({ isError }) => isError);
    expect(refused).toHaveLength(2);
    expect(refused[0]?.structuredContent).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } });
    expect((await bens.call('get_unanswered_comments')).isError).toBeFalsy();
    // More at once with a larger plan, also on the same day.
    await subscribe('creator');
    expect((await anas.call('get_unanswered_comments')).isError).toBeFalsy();
    await subscribe('creator', 'canceled');
  });
});

it('knows users by their tokens when started for several, in a database that stays read-only', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'mcp-tenants-'));
  const database = { kind: 'pglite', dataDir: join(folder, 'pglite') } as const;
  try {
    const local = await openLocalDatabase(database.dataDir);
    const app = createServices({
      repositories: createRepositories(local.db),
      adapters: createAdapterRegistry([]),
      multiUser: {},
    });
    const users = createRepositories(local.db).users;
    const { id: userId } = await users.provision(stableId('user', 'cleo'), inDays(14));
    const { token } = await app.mcpTokens.createToken({ userId, label: 'Agent' });
    await local.close();

    const crm = await openCrm({ database, isMultiUser: true, allowPrivateNotes: false, maxCallsPerDay: 9 });
    const authenticate = crm.createAuthenticator(null);
    expect(await authenticate(`Bearer ${token}`)).toBe(userId);
    expect(await authenticate(`Bearer ${token.slice(0, -1)}`)).toBeNull();
    expect(await authenticate(token)).toBeNull();
    expect(await authenticate(undefined)).toBeNull();
    await crm.close();

    const personal = await openCrm({ database, isMultiUser: false, allowPrivateNotes: false, maxCallsPerDay: 9 });
    const secret = 'test-token-0123456789-abcdefghijklmnop';
    const check = personal.createAuthenticator(secret);
    expect(await check(`Bearer ${secret}`)).toBe(personal.localUserId);
    // A user's token is no master key.
    expect(await check(`Bearer ${token}`)).toBeNull();
    await personal.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
