import { z } from 'zod';
import type { HttpClient, HttpRequest, HttpResponse } from '../adapters/http-client.js';
import type { IsoTimestamp } from '../types.js';
import { OAuthFailedError, OAuthRejectedError } from './shared.js';

export const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
});

/** Sends a login request. Errors never include what was sent or received. */
export async function requestJson<Schema extends z.ZodType>(
  http: HttpClient,
  platformName: string,
  request: HttpRequest,
  schema: Schema,
): Promise<z.output<Schema>> {
  let response: HttpResponse;
  try {
    response = await http(request);
  } catch (error) {
    throw new OAuthFailedError(`Couldn't reach ${platformName}`, { cause: error });
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    throw new OAuthRejectedError(
      `${platformName} declined the login (${response.status}). Connect the account again.`,
    );
  }
  const parsed = schema.safeParse(response.body);
  if (response.status >= 300 || !parsed.success) {
    throw new OAuthFailedError(`${platformName} login failed (${response.status}). Try again.`);
  }
  return parsed.data;
}

export const expiryFrom = (now: Date, seconds: number | undefined): IsoTimestamp | null =>
  seconds === undefined ? null : new Date(now.getTime() + seconds * 1000).toISOString();
