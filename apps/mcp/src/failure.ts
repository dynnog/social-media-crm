import { DomainError, PlanLimitError, redactSecrets, type Upgrade } from '@social-crm/core';

/** What an agent is told about a failure. Unexpected ones can contain SQL or paths. */
export function describeFailure(
  error: unknown,
  reportError: (error: unknown) => void,
): { code: string; message: string; upgradeTo?: readonly Upgrade[] } {
  if (error instanceof DomainError) {
    return {
      code: error.code,
      message: redactSecrets(error.message),
      ...(error instanceof PlanLimitError && { upgradeTo: error.upgradeTo }),
    };
  }
  reportError(error);
  return { code: 'INTERNAL', message: 'Something went wrong on the server.' };
}
