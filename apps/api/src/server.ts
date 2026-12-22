import cors from '@fastify/cors';
import {
  feedSourceTypeSchema,
  platformSchema,
  replyInputSchema,
  type ApiErrorBody,
} from '@social-crm/core';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { toHttpFailure } from './http-errors.js';
import type { Services } from './index.js';
import { parseInput } from './services/parse-input.js';

export interface ServerOptions {
  services: Services;
  /** Every request acts as this user. There is no login yet, so only listen on localhost. */
  userId: string;
  /** Browser origins allowed to call the API. */
  allowedOrigins: string[];
  logger?: FastifyServerOptions['logger'];
}

// These only turn query strings into service input. The services own the rules
// for limits, cursors and ids.
const pageQuery = {
  limit: z.coerce.number().optional(),
  cursor: z.string().optional(),
};
const feedQuerySchema = z.object({
  ...pageQuery,
  platform: platformSchema.optional(),
  connectedAccountId: z.string().optional(),
  feedSourceType: feedSourceTypeSchema.optional(),
});
const commentsQuerySchema = z.object(pageQuery);
const postParamsSchema = z.object({ postId: z.string() });
const replyBodySchema = replyInputSchema.pick({
  connectedAccountId: true,
  body: true,
  parentCommentId: true,
});

const only = <T>(value: T | undefined): T[] | undefined =>
  value === undefined ? undefined : [value];

/** A thin HTTP layer: translate the request, call one service method, return its result. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const { services, userId } = options;
  const app = Fastify({ logger: options.logger ?? false });

  await app.register(cors, { origin: options.allowedOrigins, methods: ['GET', 'POST'] });

  app.setErrorHandler((error, request, reply) => {
    const failure = toHttpFailure(error);
    if (failure.status >= 500) request.log.error(error);
    return reply
      .status(failure.status)
      .headers(failure.headers ?? {})
      .send(failure.body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ApiErrorBody = {
      error: { code: 'ROUTE_NOT_FOUND', message: `No route for ${request.method} ${request.url}` },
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
    const comment = await services.comments.replyToPost({ ...input, userId, postId });
    return reply.status(201).send(comment);
  });

  return app;
}
