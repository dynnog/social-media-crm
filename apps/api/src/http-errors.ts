import {
  AuthExpiredError,
  ConflictError,
  DomainError,
  NotFoundError,
  PlatformMismatchError,
  RateLimitError,
  ReplyNotSupportedError,
  ValidationError,
  type ApiErrorBody,
} from '@social-crm/core';

export interface HttpFailure {
  status: number;
  body: ApiErrorBody;
  headers?: Record<string, string>;
}

function statusOf(error: DomainError): number {
  if (error instanceof ValidationError) return 400;
  if (error instanceof PlatformMismatchError) return 400;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  // The request is fine, but the account's state prevents it until it is reconnected.
  if (error instanceof AuthExpiredError) return 409;
  if (error instanceof ReplyNotSupportedError) return 422;
  if (error instanceof RateLimitError) return 429;
  return 500;
}

/** Client errors raised by Fastify itself, such as malformed JSON. */
function clientStatusOf(error: unknown): number | null {
  if (!(error instanceof Error) || !('statusCode' in error)) return null;
  const { statusCode } = error;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
    ? statusCode
    : null;
}

export function toHttpFailure(error: unknown): HttpFailure {
  if (error instanceof DomainError) {
    const body: ApiErrorBody = { error: { code: error.code, message: error.message } };
    if (error instanceof ReplyNotSupportedError) {
      body.error.externalUrl = error.externalUrl;
      body.error.manualReplyUrl = error.manualReplyUrl;
    }
    if (error instanceof RateLimitError && error.retryAfterMs !== null) {
      const seconds = Math.ceil(error.retryAfterMs / 1000);
      return { status: 429, body, headers: { 'retry-after': String(seconds) } };
    }
    return { status: statusOf(error), body };
  }
  const clientStatus = clientStatusOf(error);
  if (clientStatus !== null && error instanceof Error) {
    return {
      status: clientStatus,
      body: { error: { code: 'BAD_REQUEST', message: error.message } },
    };
  }
  // Unexpected errors can contain SQL or paths, so their text stays in the server log.
  return {
    status: 500,
    body: { error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } },
  };
}
