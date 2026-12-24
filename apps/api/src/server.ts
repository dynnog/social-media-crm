import cors from '@fastify/cors';
import {
  checkoutFieldsSchema,
  createContactInputSchema,
  createMcpTokenInputSchema,
  createPortalInputSchema,
  feedSourceTypeSchema,
  importLinkedInCsvInputSchema,
  importXFollowingInputSchema,
  MAX_LINKEDIN_CSV_BYTES,
  OAUTH_PROVIDERS,
  pipelineStageSchema,
  pipelineTrackSchema,
  platformSchema,
  recordInteractionInputSchema,
  replyInputSchema,
  repurposeFieldsSchema,
  syncInputSchema,
  updateContactInputSchema,
  type ApiErrorBody,
} from '@social-crm/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createBearerCheck } from './access-token.js';
import { toHttpFailure } from './http-errors.js';
import type { Identity, Services } from './index.js';
import { createLoggerOptions, type LogDestination } from './logger.js';
import { parseInput } from './services/parse-input.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Whose data the request is about. Empty on the few routes that are open to everyone. */
    userId: string;
    userEmail: string | undefined;
  }
}

export type ServerOptions = CommonOptions & (OneUser | ManyUsers);

/** A personal installation. */
interface OneUser {
  /** Every request acts as this user, and only this computer or the `mobileToken` is let in. */
  userId: string;
  authenticate?: undefined;
}

interface ManyUsers {
  userId?: undefined;
  /** Finds out who sent a request, from its `Authorization` header. */
  authenticate: (authorization: string | undefined) => Promise<Identity>;
}

interface CommonOptions {
  services: Services;
  /** Browser origins allowed to call the API. The first is where logins return to. */
  allowedOrigins: string[];
  /**
   * Public hosts that forward login callbacks here, such as a tunnel. They reach the
   * callback routes and nothing else.
   */
  callbackHosts?: string[];
  /**
   * What the mobile app sends as `Authorization: Bearer <token>`. With it, a request may
   * come from another device. Without one, only this computer is answered.
   */
  mobileToken?: string | undefined;
  /** Also answers to the name that the Android emulator has for this computer. */
  allowAndroidEmulator?: boolean;
  /** Where to write warnings and errors. Silent if left out. */
  log?: LogDestination;
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
const ANDROID_EMULATOR_HOST = '10.0.2.2';
/** Where connections from this computer come from. */
const LOOPBACK_ADDRESS = /^(?:::1|(?:::ffff:)?127\.\d+\.\d+\.\d+)$/;
/** Every other method can change the user's data, so other sites may not send it. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CALLBACK_PATH = /^\/api\/oauth\/\w+\/callback$/;
const WEBHOOK_PATH = '/api/webhooks/stripe';
/** Where the web app finishes a login that a platform sent back. */
const CONNECT_PAGE = '/connect';

// These only turn query strings into service input. The services own the rules
// for limits, cursors and ids.
const pageQuery = {
  limit: z.coerce.number().optional(),
  cursor: z.string().optional(),
};
const flag = z.enum(['true', 'false']).transform((value) => value === 'true').optional();
const feedQuerySchema = z.object({
  ...pageQuery,
  platform: platformSchema.optional(),
  connectedAccountId: z.string().optional(),
  feedSourceType: feedSourceTypeSchema.optional(),
  contactId: z.string().optional(),
  needsReply: flag,
  sinceDays: z.coerce.number().optional(),
});
const contactsQuerySchema = z.object({
  ...pageQuery,
  q: z.string().optional(),
  tag: z.string().optional(),
  staleDays: z.coerce.number().optional(),
  pipelineTrack: pipelineTrackSchema.optional(),
  pipelineStage: pipelineStageSchema.optional(),
  followUpDue: flag,
});
const contactParamsSchema = z.object({ contactId: z.string() });
const newContactBodySchema = createContactInputSchema.omit({ userId: true });
const contactChangesBodySchema = updateContactInputSchema.omit({ userId: true, contactId: true });
const interactionBodySchema = recordInteractionInputSchema.omit({ userId: true, contactId: true });
const feedSelectionBodySchema = z.object({
  includeIds: z.array(z.string()).optional(),
  excludeIds: z.array(z.string()).optional(),
});
const linkedInCsvBodySchema = importLinkedInCsvInputSchema.omit({ userId: true });
const xFollowingBodySchema = importXFollowingInputSchema.omit({ userId: true });
/** Line breaks and quotes take two characters in JSON. The service checks the real size. */
const CSV_BODY_LIMIT = 2 * MAX_LINKEDIN_CSV_BYTES;
const commentsQuerySchema = z.object(pageQuery);
const postParamsSchema = z.object({ postId: z.string() });
const replyBodySchema = replyInputSchema.omit({ userId: true, postId: true });
const briefingsQuerySchema = z.object(pageQuery);
const repurposeBodySchema = repurposeFieldsSchema.omit({ userId: true });
const syncBodySchema = syncInputSchema.omit({ userId: true });
const oauthParamsSchema = z.object({ platform: z.enum(OAUTH_PROVIDERS) });
const callbackQuerySchema = z.object({ code: z.string().optional(), state: z.string().optional() });

const checkoutBodySchema = checkoutFieldsSchema.omit({ userId: true, email: true });
const portalBodySchema = createPortalInputSchema.omit({ userId: true });
const mcpTokenBodySchema = createMcpTokenInputSchema.omit({ userId: true });
const mcpTokenParamsSchema = z.object({ tokenId: z.string() });
const mcpConsentBodySchema = z.object({ granted: z.boolean(), version: z.string().optional() });

/** Without the query string, which can carry one-time login codes. */
const pathOf = (url: string): string => url.split('?', 1)[0] ?? '';

const only = <T>(value: T | undefined): T[] | undefined =>
  value === undefined ? undefined : [value];

/** A thin HTTP layer: translate the request, call one service method, return its result. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const { services, authenticate } = options;
  const app = Fastify({
    logger: options.log ? createLoggerOptions(options.log) : false,
    // `request.ip` has to be the address of the connection, never one claimed in a header.
    trustProxy: false,
  });
  const callbackHosts = new Set(options.callbackHosts);
  const localHosts = new Set(LOCAL_HOSTS);
  if (options.allowAndroidEmulator) localHosts.add(ANDROID_EMULATOR_HOST);
  const hasMobileToken = options.mobileToken ? createBearerCheck(options.mobileToken) : null;

  app.decorateRequest('userId', '');
  app.decorateRequest('userEmail', undefined);
  /** What platforms and Stripe call. The first is checked by its `state`, the other by its signature. */
  const isOpen = (url: string): boolean => {
    const path = pathOf(url);
    return path === '/health' || path === WEBHOOK_PATH || CALLBACK_PATH.test(path);
  };

  app.addHook('onRequest', async (request, reply) => {
    const refuse = (status: 401 | 403, code: string, message: string) => {
      const body: ApiErrorBody = { error: { code, message } };
      if (status === 401) reply.header('www-authenticate', 'Bearer');
      return reply.status(status).send(body);
    };
    const { origin, authorization } = request.headers;
    // CORS hides responses from other sites but still lets simple POSTs through.
    if (!SAFE_METHODS.has(request.method) && origin && !options.allowedOrigins.includes(origin)) {
      return refuse(403, 'ORIGIN_NOT_ALLOWED', 'This site may not use the API.');
    }

    if (authenticate) return undefined;

    request.userId = options.userId;
    // Only browsers send an origin, and the token is not for them.
    if (hasMobileToken && !origin) {
      if (hasMobileToken(authorization)) return undefined;
      if (authorization !== undefined) {
        return refuse(401, 'INVALID_TOKEN', 'The token is not the MOBILE_API_TOKEN of this API.');
      }
    }
    // Any program can claim to have asked for localhost, but not that it is on this computer.
    const isFromHere = LOOPBACK_ADDRESS.test(request.ip);
    if (!isFromHere && !origin) {
      return refuse(401, 'TOKEN_REQUIRED', 'Other devices need the MOBILE_API_TOKEN of this API.');
    }
    // A malicious page can point its own domain at this machine to read the API as if
    // it were local. Its requests still carry that domain as the host.
    const isCallback =
      CALLBACK_PATH.test(pathOf(request.url)) && callbackHosts.has(request.hostname);
    if (!isFromHere || (!localHosts.has(request.hostname) && !isCallback)) {
      return refuse(403, 'HOST_NOT_ALLOWED', 'This API only answers on localhost.');
    }
    return undefined;
  });

  await app.register(cors, {
    origin: options.allowedOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });

  if (authenticate) {
    // After `cors`, which answers preflight requests, and without whose headers a browser would
    // not even let the web app see that its session has expired.
    app.addHook('onRequest', async (request) => {
      if (isOpen(request.url)) return;
      const identity = await authenticate(request.headers.authorization);
      request.userId = identity.userId;
      request.userEmail = identity.email;
    });
  }

  app.setErrorHandler((error, request, reply) => {
    const failure = toHttpFailure(error);
    if (failure.status >= 500) request.log.error({ err: error, req: request }, 'Request failed');
    // The user sees a 409, but the cause is a failure worth investigating.
    else if (failure.body.error.code === 'REPLY_OUTCOME_UNKNOWN') {
      request.log.warn({ err: error, req: request }, 'Reply outcome unknown');
    }
    return reply
      .status(failure.status)
      .headers(failure.headers ?? {})
      .send(failure.body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ApiErrorBody = {
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `No route for ${request.method} ${pathOf(request.url)}`,
      },
    };
    return reply.status(404).send(body);
  });

  app.get('/health', () => ({ status: 'ok' }));

  app.get('/api/accounts', async ({ userId }) => ({
    items: await services.accounts.listAccounts({ userId }),
  }));

  app.get('/api/feed', (request) => {
    const query = parseInput(feedQuerySchema, request.query);
    return services.feed.listFeed({
      userId: request.userId,
      limit: query.limit,
      cursor: query.cursor,
      platforms: only(query.platform),
      connectedAccountIds: only(query.connectedAccountId),
      feedSourceTypes: only(query.feedSourceType),
      contactId: query.contactId,
      needsReply: query.needsReply,
      sinceDays: query.sinceDays,
    });
  });

  app.get('/api/posts/:postId/comments', (request) => {
    const { postId } = parseInput(postParamsSchema, request.params);
    return services.comments.listComments({
      ...parseInput(commentsQuerySchema, request.query),
      userId: request.userId,
      postId,
    });
  });

  app.post('/api/posts/:postId/replies', async (request, reply) => {
    const { postId } = parseInput(postParamsSchema, request.params);
    const input = parseInput(replyBodySchema, request.body);
    const header = request.headers['idempotency-key'];
    const idempotencyKey = typeof header === 'string' ? header : input.idempotencyKey;
    const comment = await services.comments.replyToPost({
      ...input,
      idempotencyKey,
      userId: request.userId,
      postId,
    });
    return reply.status(201).send(comment);
  });

  app.post('/api/posts/:postId/triage', ({ params, userId }) =>
    services.feed.triagePost({ ...parseInput(postParamsSchema, params), userId }),
  );

  app.get('/api/contacts', (request) => {
    const { q, ...query } = parseInput(contactsQuerySchema, request.query);
    return services.crm.listContacts({ ...query, search: q, userId: request.userId });
  });

  app.post('/api/contacts', async ({ body, userId }, reply) => {
    const input = parseInput(newContactBodySchema, body);
    return reply.status(201).send(await services.crm.createContact({ ...input, userId }));
  });

  app.post('/api/contacts/feed-selection', ({ body, userId }) =>
    services.crm.setFeedSelection({ ...parseInput(feedSelectionBodySchema, body), userId }),
  );

  app.post('/api/contacts/import/linkedin-csv', { bodyLimit: CSV_BODY_LIMIT }, ({ body, userId }) =>
    services.crm.importLinkedInCsv({ ...parseInput(linkedInCsvBodySchema, body), userId }),
  );

  app.post('/api/contacts/import/x-following', ({ body, userId }) =>
    services.crm.importXFollowing({ ...parseInput(xFollowingBodySchema, body), userId }),
  );

  app.get('/api/contacts/:contactId', ({ params, userId }) =>
    services.crm.getContact({ ...parseInput(contactParamsSchema, params), userId }),
  );

  app.patch('/api/contacts/:contactId', (request) =>
    services.crm.updateContact({
      ...parseInput(contactChangesBodySchema, request.body),
      ...parseInput(contactParamsSchema, request.params),
      userId: request.userId,
    }),
  );

  app.delete('/api/contacts/:contactId', async (request, reply) => {
    await services.crm.deleteContact({
      ...parseInput(contactParamsSchema, request.params),
      userId: request.userId,
    });
    return reply.status(204).send();
  });

  app.post('/api/contacts/:contactId/interactions', (request) =>
    services.crm.recordInteraction({
      ...parseInput(interactionBodySchema, request.body ?? {}),
      ...parseInput(contactParamsSchema, request.params),
      userId: request.userId,
    }),
  );

  app.post('/api/contacts/:contactId/follow-up/complete', ({ params, userId }) =>
    services.crm.completeFollowUp({ ...parseInput(contactParamsSchema, params), userId }),
  );

  app.get('/api/briefings', (request) =>
    services.briefings.listBriefings({
      ...parseInput(briefingsQuerySchema, request.query),
      userId: request.userId,
    }),
  );

  // Wrapped, because there may be none yet and an empty body is not JSON.
  app.get('/api/briefings/latest', async ({ userId }) => ({
    briefing: await services.briefings.getLatestBriefing({ userId }),
  }));

  app.post('/api/briefings/generate', async ({ userId }, reply) =>
    reply.status(201).send(await services.briefings.generateBriefing({ userId })),
  );

  app.post('/api/ai/repurpose', (request) =>
    services.briefings.repurposeContent({
      ...parseInput(repurposeBodySchema, request.body),
      userId: request.userId,
    }),
  );

  app.get('/api/config/capabilities', () => services.oauth.capabilities());

  app.get('/api/usage', ({ userId }) => services.usage.getUsage({ userId }));

  app.post('/api/sync', ({ body, userId }) =>
    services.sync.sync({ ...parseInput(syncBodySchema, body ?? {}), userId }),
  );

  app.get('/api/oauth/:platform/start', async (request, reply) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    const { url } = await services.oauth.start({ userId: request.userId, provider: platform });
    return reply.redirect(url);
  });

  // For requests that carry who is signed in, which a link cannot.
  app.post('/api/oauth/:platform/start', (request) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    return services.oauth.start({ userId: request.userId, provider: platform });
  });

  app.get('/api/oauth/:platform/callback', async (request, reply) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    const query = parseInput(callbackQuerySchema, request.query);
    const web = options.allowedOrigins[0] ?? '';
    if (authenticate) {
      // Nobody can tell from this request who is signed in. If it were enough to have a `state`,
      // one user could have another one's account connected to their own, by sending them the
      // link to log in. So the web app takes it from here. What follows a # is never sent on.
      const result = new URLSearchParams({
        platform,
        // Not just "code", which the web app's own login would take for its own.
        ...(query.code !== undefined && { oauth_code: query.code }),
        ...(query.state !== undefined && { oauth_state: query.state }),
      });
      return reply.redirect(`${web}${CONNECT_PAGE}#${result}`);
    }
    const { connectedAccountIds } = await services.oauth.complete({
      ...query,
      userId: request.userId,
      provider: platform,
    });
    const outcome = connectedAccountIds.length > 0 ? 'connected' : 'declined';
    return reply.redirect(`${web}/?login=${outcome}`);
  });

  app.post('/api/oauth/:platform/complete', (request) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    return services.oauth.complete({
      ...parseInput(callbackQuerySchema, request.body),
      userId: request.userId,
      provider: platform,
    });
  });

  app.get('/api/billing/status', ({ userId }) => services.billing.getStatus({ userId }));

  app.post('/api/billing/checkout', (request) =>
    services.billing.createCheckout({
      ...parseInput(checkoutBodySchema, request.body),
      userId: request.userId,
      email: request.userEmail,
    }),
  );

  app.post('/api/billing/portal', (request) =>
    services.billing.createPortal({
      ...parseInput(portalBodySchema, request.body),
      userId: request.userId,
    }),
  );

  app.get('/api/mcp/tokens', async ({ userId }) => ({
    items: await services.mcpTokens.listTokens({ userId }),
  }));

  app.post('/api/mcp/tokens', async (request, reply) => {
    const { label } = parseInput(mcpTokenBodySchema, request.body);
    const token = await services.mcpTokens.createToken({ label, userId: request.userId });
    return reply.status(201).header('cache-control', 'no-store').send(token);
  });

  app.delete('/api/mcp/tokens/:tokenId', async (request, reply) => {
    const { tokenId } = parseInput(mcpTokenParamsSchema, request.params);
    await services.mcpTokens.revokeToken({ tokenId, userId: request.userId });
    return reply.status(204).send();
  });

  app.get('/api/mcp/consent', ({ userId }) => services.mcpAccess.getConsent({ userId }));

  app.post('/api/mcp/consent', (request) => {
    const { granted, version = '' } = parseInput(mcpConsentBodySchema, request.body);
    const { userId } = request;
    return services.mcpAccess.setConsent(
      granted ? { userId, granted, version } : { userId, granted },
    );
  });

  // By itself, because what is signed are the exact bytes, before anybody reads them as JSON.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) =>
      done(null, body),
    );
    scope.post(WEBHOOK_PATH, async (request) => {
      const signature = request.headers['stripe-signature'];
      await services.billing.handleWebhook({
        payload: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        signature: typeof signature === 'string' ? signature : undefined,
      });
      return { received: true };
    });
  });

  return app;
}
