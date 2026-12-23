import { redactSecrets } from '@social-crm/core';
import type { FastifyRequest } from 'fastify';

export interface LogDestination {
  write(line: string): void;
}

interface ErrorDescription {
  [key: string]: unknown;
  type: string;
  message: string;
  stack: string;
}

/** An error with its causes, as text, so that no attached request or token is written. */
function describeError(error: unknown): ErrorDescription {
  if (!(error instanceof Error)) return { type: 'unknown', message: 'Unknown error', stack: '' };
  return {
    type: error.name,
    message: redactSecrets(error.message),
    stack: redactSecrets(error.stack ?? ''),
    ...(error.cause instanceof Error && { cause: describeError(error.cause) }),
  };
}

export const createLoggerOptions = (stream: LogDestination) => ({
  level: 'warn',
  stream,
  serializers: {
    err: describeError,
    // Without the query string: login callbacks carry one-time codes in it.
    req: (request: FastifyRequest) => ({
      method: request.method,
      path: request.url.split('?', 1)[0],
    }),
  },
});
