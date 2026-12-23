import { randomBytes, sha256, toBase64Url } from '../crypto/encoding.js';
import { DomainError, ValidationError } from '../errors.js';
import type { IsoTimestamp, Platform } from '../types.js';
import type { OAuthProviderName } from './providers.js';

export interface OAuthClientConfig {
  clientId: string;
  /** Optional only for X, which also supports public clients. */
  clientSecret: string | null;
  redirectUri: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  /** `null` if the platform set no expiry. */
  expiresAt: IsoTimestamp | null;
}

/** An account the user granted access to, before it is stored. */
export interface AuthorizedAccount {
  platform: Platform;
  platformAccountId: string;
  handle: string;
  displayName: string;
  tokens: OAuthTokens;
}

export interface OAuthProvider {
  readonly name: OAuthProviderName;
  readonly platforms: readonly Platform[];
  /** Where to send the user. */
  authorizeUrl(request: { state: string; codeChallenge: string }): string;
  /** Exchanges the callback's code. One login can grant several accounts. */
  connect(callback: { code: string; codeVerifier: string }): Promise<AuthorizedAccount[]>;
  /** Rejects with `OAuthRejectedError` if the user has to log in again. */
  refresh(tokens: OAuthTokens): Promise<OAuthTokens>;
}

/** The callback was not started here, was already used, or took too long. */
export class OAuthStateError extends ValidationError {
  override readonly code = 'OAUTH_STATE_INVALID';

  constructor() {
    super('This login link is invalid or has expired. Start connecting the account again.');
  }
}

export class OAuthNotConfiguredError extends DomainError {
  readonly code = 'OAUTH_NOT_CONFIGURED';

  constructor(provider: OAuthProviderName) {
    super(`Connecting ${provider} accounts is not set up. See .env.example.`);
  }
}

/** The platform could not be reached or answered unexpectedly. */
export class OAuthFailedError extends DomainError {
  readonly code: string = 'OAUTH_FAILED';
}

/** The platform declined the code or token. Trying again will not help. */
export class OAuthRejectedError extends OAuthFailedError {
  override readonly code = 'OAUTH_REJECTED';
}

export const createState = (): string => toBase64Url(randomBytes(32));

/** Stored instead of the state itself, so a database leak does not expose live logins. */
export const hashState = async (state: string): Promise<string> =>
  toBase64Url(await sha256(state));

/** RFC 7636. The verifier stays here; only its hash travels through the browser. */
export async function createPkce(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  const codeVerifier = toBase64Url(randomBytes(32));
  return { codeVerifier, codeChallenge: await pkceChallenge(codeVerifier) };
}

export const pkceChallenge = async (codeVerifier: string): Promise<string> =>
  toBase64Url(await sha256(codeVerifier));
