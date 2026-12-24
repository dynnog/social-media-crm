/** Tokens with which other programs and devices prove that the user let them in. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const MIN_TOKEN_LENGTH = 32;
/** Far below any random token of that length, but catches `xxxx…` and the like. */
const MIN_DISTINCT_CHARACTERS = 8;

export const CREATE_TOKEN =
  'Create one with: node -p "require(\'crypto\').randomBytes(32).toString(\'hex\')"';

/** A setting with a token that cannot be guessed. `error` says why it is needed. */
export const strongTokenSchema = (error?: string) =>
  z
    .string(error)
    .regex(/^[\w.~+/=-]*$/, 'must only have letters, digits and . _ ~ + / = -')
    .refine(
      (token) => token.length >= MIN_TOKEN_LENGTH && new Set(token).size >= MIN_DISTINCT_CHARACTERS,
      `must be random and have at least ${MIN_TOKEN_LENGTH} characters. ${CREATE_TOKEN}`,
    );

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** The token in an `Authorization: Bearer <token>` header, if it has one. */
export const bearerTokenOf = (authorization: string | undefined): string | undefined =>
  /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];

/** Checks `Authorization: Bearer <token>` headers. */
export function createBearerCheck(expected: string): (authorization: string | undefined) => boolean {
  const expectedDigest = digest(expected);
  return (authorization) => {
    const token = bearerTokenOf(authorization);
    // Digests have the same length, so the time taken says nothing about the token.
    return token !== undefined && timingSafeEqual(digest(token), expectedDigest);
  };
}
