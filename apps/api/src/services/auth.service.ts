import { AuthenticationError, trialEndFrom, type UserRepository } from '@social-crm/core';
import { bearerTokenOf } from '../access-token.js';
import type { TokenVerifier } from '../auth/supabase-jwt.js';

export interface Identity {
  userId: string;
  /** Of the Ura account. Not stored, because it can change there. */
  email: string | undefined;
}

export interface AuthService {
  /**
   * Finds out who sent a request, from its `Authorization` header. Somebody who is here for the
   * first time is added, with a trial. Rejects with `AuthenticationError` or
   * `AuthUnavailableError`.
   */
  authenticate(authorization: string | undefined): Promise<Identity>;
}

export function createAuthService(deps: {
  users: UserRepository;
  verify: TokenVerifier;
  now: () => Date;
}): AuthService {
  return {
    async authenticate(authorization) {
      const token = bearerTokenOf(authorization);
      if (!token) throw new AuthenticationError('Sign in with your Ura account first.');
      const { authUserId, email } = await deps.verify(token);
      const user = await deps.users.provision(authUserId, trialEndFrom(deps.now()));
      return { userId: user.id, email };
    },
  };
}
