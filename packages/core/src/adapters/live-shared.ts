import type { z } from 'zod';
import { AdapterError } from '../adapter.js';
import { redactSecrets } from '../redact.js';
import { handleSchema } from '../schemas.js';
import {
  PLATFORM_LABELS,
  UNKNOWN_HANDLE,
  type ConnectedAccount,
  type IsoTimestamp,
  type Platform,
} from '../types.js';

/** Supplies a valid access token, refreshing it first if needed. */
export type AccessTokenProvider = (account: ConnectedAccount) => Promise<string>;

/** Meta writes `+0000`, which is not valid in every JavaScript engine. */
export function toIsoTimestamp(platform: Platform, value: string): IsoTimestamp {
  const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (Number.isNaN(date.getTime())) {
    throw new AdapterError(platform, `${PLATFORM_LABELS[platform]} sent an invalid date`);
  }
  return date.toISOString();
}

/** First usable handle. Some platforms omit it for private or deleted users. */
export function toHandle(...candidates: (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    const parsed = handleSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return UNKNOWN_HANDLE;
}

/** Comments always have text here, but platforms allow replies that are only an image. */
export const commentText = (text: string | null | undefined): string =>
  text?.trim() || '(no text)';

export function parseBody<Schema extends z.ZodType>(
  platform: Platform,
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(body);
  // The Zod error is not attached: it can quote what the platform sent.
  if (!parsed.success) {
    throw new AdapterError(platform, `${PLATFORM_LABELS[platform]} sent a response this app does not understand`);
  }
  return parsed.data;
}

/** Upstream text is shown to the user, so it is shortened and stripped of credentials. */
export const describeUpstream = (text: string | undefined): string =>
  text ? redactSecrets(text).slice(0, 200) : 'no reason given';
