import {
  AdapterError,
  AiProviderError,
  AuthenticationError,
  AuthExpiredError,
  AuthUnavailableError,
  BillingUnavailableError,
  ConflictError,
  DomainError,
  HandleTakenError,
  NotFoundError,
  OAuthFailedError,
  OAuthNotConfiguredError,
  OAuthRejectedError,
  PlanLimitError,
  PlatformMismatchError,
  QuotaExceededError,
  RateLimitError,
  redactSecrets,
  ReplyLinkBlockedError,
  ReplyNotSupportedError,
  ReplyOutcomeUnknownError,
  SpendCapReachedError,
  SpendLimitError,
  ValidationError,
  WebhookSignatureError,
  type ApiErrorBody,
} from '@social-crm/core';

export interface HttpFailure {
  status: number;
  body: ApiErrorBody;
  headers?: Record<string, string>;
}

function statusOf(error: DomainError): number {
  if (error instanceof ValidationError || error instanceof WebhookSignatureError) return 400;
  if (error instanceof AuthenticationError) return 401;
  if (error instanceof PlanLimitError) return 403;
  if (error instanceof PlatformMismatchError) return 400;
  if (error instanceof OAuthRejectedError) return 400;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  if (error instanceof OAuthNotConfiguredError) return 409;
  if (error instanceof ReplyOutcomeUnknownError) return 409;
  // The request is fine, but the account's state prevents it until it is reconnected.
  if (error instanceof AuthExpiredError) return 409;
  if (error instanceof ReplyNotSupportedError || error instanceof ReplyLinkBlockedError) return 422;
  if (error instanceof RateLimitError || error instanceof QuotaExceededError) return 429;
  if (error instanceof SpendCapReachedError || error instanceof SpendLimitError) return 429;
  if (error instanceof AiProviderError) {
    if (error.code === 'AI_RATE_LIMITED' || error.code === 'AI_SPEND_LIMIT') return 429;
    return error.code === 'AI_UNAVAILABLE' ? 503 : 502;
  }
  if (error instanceof AuthUnavailableError || error instanceof BillingUnavailableError) return 503;
  // The platform is the one that failed, not this server.
  if (error instanceof AdapterError || error instanceof OAuthFailedError) return 502;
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
    const body: ApiErrorBody = { error: { code: error.code, message: redactSecrets(error.message) } };
    if (error instanceof ReplyOutcomeUnknownError) body.error.externalUrl = error.externalUrl;
    if (error instanceof ReplyNotSupportedError) {
      body.error.externalUrl = error.externalUrl;
      body.error.manualReplyUrl = error.manualReplyUrl;
    }
    if (error instanceof HandleTakenError) {
      const { handle, contact } = error;
      body.error.conflict = { ...handle, contactId: contact.id, contactName: contact.displayName };
    }
    if (error instanceof PlanLimitError) {
      const { feature, tier, upgradeTo } = error;
      body.error.upgrade = { feature, tier, upgradeTo: [...upgradeTo] };
    }
    if (error instanceof AuthenticationError) {
      return { status: 401, body, headers: { 'www-authenticate': 'Bearer' } };
    }
    if (
      (error instanceof RateLimitError || error instanceof AiProviderError) &&
      error.retryAfterMs !== null &&
      error.retryAfterMs > 0
    ) {
      const seconds = Math.ceil(error.retryAfterMs / 1000);
      return { status: statusOf(error), body, headers: { 'retry-after': String(seconds) } };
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
