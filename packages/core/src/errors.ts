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
    readonly entity: 'account' | 'post' | 'comment' | 'contact',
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
