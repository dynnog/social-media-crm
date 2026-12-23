import cors from '@fastify/cors';
import {
  createContactInputSchema,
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
import { toHttpFailure } from './http-errors.js';
import type { Services } from './index.js';
import { createLoggerOptions, type LogDestination } from './logger.js';
import { parseInput } from './services/parse-input.js';

export interface ServerOptions {
  services: Services;
  /** Every request acts as this user. There is no login yet, so only listen on localhost. */
  userId: string;
  /** Browser origins allowed to call the API. The first is where logins return to. */
  allowedOrigins: string[];
  /**
   * Public hosts that forward login callbacks here, such as a tunnel. They reach the
   * callback routes and nothing else.
   */
  callbackHosts?: string[];
  /** Where to write warnings and errors. Silent if left out. */
  log?: LogDestination;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Every other method can change the user's data, so other sites may not send it. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CALLBACK_PATH = /^\/api\/oauth\/\w+\/callback$/;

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

/** Without the query string, which can carry one-time login codes. */
const pathOf = (url: string): string => url.split('?', 1)[0] ?? '';

const only = <T>(value: T | undefined): T[] | undefined =>
  value === undefined ? undefined : [value];

/** A thin HTTP layer: translate the request, call one service method, return its result. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const { services, userId } = options;
  const app = Fastify({ logger: options.log ? createLoggerOptions(options.log) : false });
  const callbackHosts = new Set(options.callbackHosts);

  app.addHook('onRequest', async (request, reply) => {
    const refuse = (code: string, message: string) => {
      const body: ApiErrorBody = { error: { code, message } };
      return reply.status(403).send(body);
    };
    // A malicious page can point its own domain at this machine to read the API as if
    // it were local. Its requests still carry that domain as the host.
    const path = pathOf(request.url);
    const isCallback = CALLBACK_PATH.test(path) && callbackHosts.has(request.hostname);
    if (!LOCAL_HOSTS.has(request.hostname) && !isCallback) {
      return refuse('HOST_NOT_ALLOWED', 'This API only answers on localhost.');
    }
    // CORS hides responses from other sites but still lets simple POSTs through.
    const { origin } = request.headers;
    if (!SAFE_METHODS.has(request.method) && origin && !options.allowedOrigins.includes(origin)) {
      return refuse('ORIGIN_NOT_ALLOWED', 'This site may not use the API.');
    }
    return undefined;
  });

  await app.register(cors, {
    origin: options.allowedOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });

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

  app.get('/api/accounts', async () => ({
    items: await services.accounts.listAccounts({ userId }),
  }));

  app.get('/api/feed', (request) => {
    const query = parseInput(feedQuerySchema, request.query);
    return services.feed.listFeed({
      userId,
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
      userId,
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
      userId,
      postId,
    });
    return reply.status(201).send(comment);
  });

  app.post('/api/posts/:postId/triage', (request) =>
    services.feed.triagePost({ ...parseInput(postParamsSchema, request.params), userId }),
  );

  app.get('/api/contacts', (request) => {
    const { q, ...query } = parseInput(contactsQuerySchema, request.query);
    return services.crm.listContacts({ ...query, search: q, userId });
  });

  app.post('/api/contacts', async (request, reply) => {
    const input = parseInput(newContactBodySchema, request.body);
    return reply.status(201).send(await services.crm.createContact({ ...input, userId }));
  });

  app.post('/api/contacts/feed-selection', (request) =>
    services.crm.setFeedSelection({ ...parseInput(feedSelectionBodySchema, request.body), userId }),
  );

  app.post('/api/contacts/import/linkedin-csv', { bodyLimit: CSV_BODY_LIMIT }, (request) =>
    services.crm.importLinkedInCsv({ ...parseInput(linkedInCsvBodySchema, request.body), userId }),
  );

  app.post('/api/contacts/import/x-following', (request) =>
    services.crm.importXFollowing({ ...parseInput(xFollowingBodySchema, request.body), userId }),
  );

  app.get('/api/contacts/:contactId', (request) =>
    services.crm.getContact({ ...parseInput(contactParamsSchema, request.params), userId }),
  );

  app.patch('/api/contacts/:contactId', (request) =>
    services.crm.updateContact({
      ...parseInput(contactChangesBodySchema, request.body),
      ...parseInput(contactParamsSchema, request.params),
      userId,
    }),
  );

  app.delete('/api/contacts/:contactId', async (request, reply) => {
    await services.crm.deleteContact({
      ...parseInput(contactParamsSchema, request.params),
      userId,
    });
    return reply.status(204).send();
  });

  app.post('/api/contacts/:contactId/interactions', (request) =>
    services.crm.recordInteraction({
      ...parseInput(interactionBodySchema, request.body ?? {}),
      ...parseInput(contactParamsSchema, request.params),
      userId,
    }),
  );

  app.post('/api/contacts/:contactId/follow-up/complete', (request) =>
    services.crm.completeFollowUp({ ...parseInput(contactParamsSchema, request.params), userId }),
  );

  app.get('/api/briefings', (request) =>
    services.briefings.listBriefings({
      ...parseInput(briefingsQuerySchema, request.query),
      userId,
    }),
  );

  // Wrapped, because there may be none yet and an empty body is not JSON.
  app.get('/api/briefings/latest', async () => ({
    briefing: await services.briefings.getLatestBriefing({ userId }),
  }));

  app.post('/api/briefings/generate', async (_request, reply) =>
    reply.status(201).send(await services.briefings.generateBriefing({ userId })),
  );

  app.post('/api/ai/repurpose', (request) =>
    services.briefings.repurposeContent({
      ...parseInput(repurposeBodySchema, request.body),
      userId,
    }),
  );

  app.get('/api/config/capabilities', () => services.oauth.capabilities());

  app.post('/api/sync', (request) =>
    services.sync.sync({ ...parseInput(syncBodySchema, request.body ?? {}), userId }),
  );

  app.get('/api/oauth/:platform/start', async (request, reply) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    const { url } = await services.oauth.start({ userId, provider: platform });
    return reply.redirect(url);
  });

  app.get('/api/oauth/:platform/callback', async (request, reply) => {
    const { platform } = parseInput(oauthParamsSchema, request.params);
    const { connectedAccountIds } = await services.oauth.complete({
      ...parseInput(callbackQuerySchema, request.query),
      userId,
      provider: platform,
    });
    const outcome = connectedAccountIds.length > 0 ? 'connected' : 'declined';
    return reply.redirect(`${options.allowedOrigins[0] ?? ''}/?login=${outcome}`);
  });

  return app;
}
