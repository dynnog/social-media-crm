import { createHash } from 'node:crypto';
import { AuthenticationError, AuthUnavailableError } from '@social-crm/core';
import {
  createRemoteJWKSet,
  customFetch,
  decodeJwt,
  decodeProtectedHeader,
  errors,
  jwtVerify,
  type JWTPayload,
} from 'jose';
import { z } from 'zod';

const AUDIENCE = 'authenticated';
const ASYMMETRIC = ['ES256', 'RS256'];
const CLOCK_TOLERANCE_S = 5;
const TIMEOUT_MS = 5_000;
/** How long an answer about a token of the old kind counts. Signing out takes that long too. */
const LEGACY_CACHE_MS = 60_000;
const LEGACY_CACHE_SIZE = 1_000;
/** So that made-up tokens cannot make this server flood the login of all the Ura apps. */
const MAX_LEGACY_LOOKUPS = 10;

/** Who a valid access token belongs to. */
export interface VerifiedUser {
  /** The id in Supabase Auth, the same in every Ura app. */
  authUserId: string;
  email: string | undefined;
}

/**
 * Rejects with `AuthenticationError` if the token is no good, or with `AuthUnavailableError` if
 * nobody can tell at the moment.
 */
export type TokenVerifier = (token: string) => Promise<VerifiedUser>;

const claimsSchema = z.object({
  sub: z.uuid(),
  role: z.literal('authenticated'),
  email: z.email().optional().catch(undefined),
  is_anonymous: z.boolean().default(false),
});
const legacyUserSchema = z.object({ id: z.uuid(), is_anonymous: z.boolean().default(false) });

const invalid = (cause?: unknown): AuthenticationError =>
  new AuthenticationError('Your session is not valid or has expired. Sign in again.', { cause });
const unavailable = (cause?: unknown): AuthUnavailableError =>
  new AuthUnavailableError("Can't check your session right now. Try again in a moment.", { cause });

/** What is wrong with a token, as opposed to why it could not be checked. */
const isTokenError = (error: unknown): boolean =>
  error instanceof errors.JWTClaimValidationFailed ||
  error instanceof errors.JWTExpired ||
  error instanceof errors.JWTInvalid ||
  error instanceof errors.JWSInvalid ||
  error instanceof errors.JWSSignatureVerificationFailed ||
  error instanceof errors.JWKSNoMatchingKey ||
  error instanceof errors.JOSEAlgNotAllowed ||
  error instanceof errors.JOSENotSupported;

function toUser(claims: JWTPayload): VerifiedUser {
  const parsed = claimsSchema.safeParse(claims);
  // Anybody can make any number of anonymous users, and each would get a trial.
  if (!parsed.success || parsed.data.is_anonymous) throw invalid();
  return { authUserId: parsed.data.sub, email: parsed.data.email };
}

/**
 * Checks access tokens of a Supabase project. Those with an asymmetric signature are checked
 * here, with the project's public keys. Older projects sign with a shared secret, which this
 * server should not have. With a `publishableKey`, Supabase is asked about such tokens instead.
 */
export function createSupabaseVerifier(options: {
  /** Such as `https://abc.supabase.co`. */
  url: string;
  publishableKey?: string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
}): TokenVerifier {
  const { publishableKey, fetch: request = fetch, now = () => new Date() } = options;
  const issuer = `${options.url}/auth/v1`;
  const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
    timeoutDuration: TIMEOUT_MS,
    [customFetch]: request,
  });
  const known = new Map<string, number>();
  let lookups = 0;

  async function verifySignature(token: string): Promise<VerifiedUser> {
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: AUDIENCE,
        algorithms: ASYMMETRIC,
        requiredClaims: ['sub', 'exp'],
        clockTolerance: CLOCK_TOLERANCE_S,
        currentDate: now(),
      });
      return toUser(payload);
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw isTokenError(error) ? invalid(error) : unavailable(error);
    }
  }

  async function askSupabase(token: string, apiKey: string): Promise<string> {
    if (lookups >= MAX_LEGACY_LOOKUPS) throw unavailable();
    lookups += 1;
    try {
      const response = await request(`${issuer}/user`, {
        headers: { apikey: apiKey, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      if (response.status === 401 || response.status === 403) throw invalid();
      const user = legacyUserSchema.safeParse(response.ok ? await response.json() : null);
      if (!user.success) throw unavailable();
      if (user.data.is_anonymous) throw invalid();
      return user.data.id;
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof AuthUnavailableError) throw error;
      throw unavailable(error);
    } finally {
      lookups -= 1;
    }
  }

  async function verifyLegacy(token: string, apiKey: string): Promise<VerifiedUser> {
    // Not trusted yet. This only avoids asking about tokens that cannot be right.
    const claims = decodeJwt(token);
    const user = toUser(claims);
    const seconds = now().getTime() / 1_000;
    const audiences = [claims.aud ?? []].flat();
    if (
      claims.iss !== issuer ||
      !audiences.includes(AUDIENCE) ||
      claims.exp === undefined ||
      claims.exp <= seconds - CLOCK_TOLERANCE_S
    ) {
      throw invalid();
    }
    const digest = createHash('sha256').update(token).digest('hex');
    if ((known.get(digest) ?? 0) > now().getTime()) return user;
    if ((await askSupabase(token, apiKey)) !== user.authUserId) throw invalid();
    if (known.size >= LEGACY_CACHE_SIZE) known.clear();
    known.set(digest, Math.min(now().getTime() + LEGACY_CACHE_MS, claims.exp * 1_000));
    return user;
  }

  return async (token) => {
    let algorithm: string | undefined;
    try {
      algorithm = decodeProtectedHeader(token).alg;
      if (algorithm === 'HS256' && publishableKey) return await verifyLegacy(token, publishableKey);
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof AuthUnavailableError) throw error;
      throw invalid(error);
    }
    if (algorithm === undefined || !ASYMMETRIC.includes(algorithm)) throw invalid();
    return verifySignature(token);
  };
}
