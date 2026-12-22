import { v5 as uuidv5 } from 'uuid';

const NAMESPACE = '6f1d3c52-8a0b-4c0e-9a57-2f4f0f7f6b11';

export type StableIdKind =
  | 'user'
  | 'account'
  | 'contact'
  | 'contact_handle'
  | 'post'
  | 'comment'
  | 'metric';

/**
 * Derives the same UUID from the same natural key every time, so re-fetching or
 * re-seeding a record finds the existing row instead of creating another.
 */
export function stableId(kind: StableIdKind, ...naturalKey: [string, ...string[]]): string {
  return uuidv5(JSON.stringify([kind, ...naturalKey]), NAMESPACE);
}
