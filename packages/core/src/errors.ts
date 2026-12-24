import type { PlanFeature, Tier, Upgrade } from './entitlements.js';
import { PLATFORM_LABELS, type CrmContactHandle, type Platform } from './types.js';

/** Base of every expected failure. `code` is stable; clients map on it, not on messages. */
export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  readonly code: string = 'VALIDATION_FAILED';
}

export class InvalidCursorError extends ValidationError {
  override readonly code = 'INVALID_CURSOR';

  constructor() {
    super('The pagination cursor is invalid. Start again without a cursor.');
  }
}

/** Also raised for records owned by another user, so their existence is not revealed. */
export class NotFoundError extends DomainError {
  readonly code = 'NOT_FOUND';

  constructor(
    readonly entity: 'account' | 'post' | 'comment' | 'contact' | 'token',
    readonly entityId: string,
  ) {
    super(`No ${entity} found with id ${entityId}`);
  }
}

export class ConflictError extends DomainError {
  readonly code: string = 'CONFLICT';
}

/** Each handle belongs to at most one contact, so it is never moved silently. */
export class HandleTakenError extends ConflictError {
  override readonly code = 'HANDLE_TAKEN';

  constructor(
    readonly handle: CrmContactHandle,
    /** The contact that has it. */
    readonly contact: { id: string; displayName: string },
    options?: ErrorOptions,
  ) {
    super(
      `@${handle.handle} on ${PLATFORM_LABELS[handle.platform]} is already linked to ${contact.displayName}`,
      options,
    );
  }
}

export class PlatformMismatchError extends DomainError {
  readonly code = 'PLATFORM_MISMATCH';

  constructor(
    readonly accountPlatform: Platform,
    readonly expected: readonly Platform[],
  ) {
    super(`This ${PLATFORM_LABELS[accountPlatform]} account cannot be used here; expected ${expected.map((platform) => PLATFORM_LABELS[platform]).join(' or ')}`);
  }
}

/** Something that may only be done so many times a day or a month was done that often. */
export class QuotaExceededError extends DomainError {
  readonly code = 'QUOTA_EXCEEDED';
}

/** X charges much more for replies with a link, so they are off unless the user allows them. */
export class ReplyLinkBlockedError extends DomainError {
  readonly code = 'REPLY_LINK_BLOCKED';

  constructor(
    /** What X would turn into a link. */
    readonly link: string,
  ) {
    const shown = link.length > 80 ? `${link.slice(0, 80)}…` : link;
    super(
      `Links in X replies are turned off, because X can charge $0.20 for each. X may take "${shown}" for one. Remove it or put a space in it, or reply on X itself.`,
    );
  }
}

/** The request does not say who sent it, or not in a way that can be trusted. */
export class AuthenticationError extends DomainError {
  readonly code = 'UNAUTHENTICATED';
}

/** Nobody can sign in at the moment, which says nothing about this request. */
export class AuthUnavailableError extends DomainError {
  readonly code = 'AUTH_UNAVAILABLE';
}

/** The user's plan does not include this, or not as much of it. Nothing was changed. */
export class PlanLimitError extends DomainError {
  readonly code = 'PLAN_LIMIT_REACHED';

  constructor(
    message: string,
    readonly feature: PlanFeature,
    readonly tier: Tier,
    /** What would help, the cheapest first. Empty if nothing does. */
    readonly upgradeTo: readonly Upgrade[],
  ) {
    super(message);
  }
}

/** The payment provider failed or cannot be reached. */
export class BillingUnavailableError extends DomainError {
  readonly code = 'BILLING_UNAVAILABLE';
}

/** Something claims to come from the payment provider, but is not signed by it. */
export class WebhookSignatureError extends DomainError {
  readonly code = 'INVALID_SIGNATURE';
}
