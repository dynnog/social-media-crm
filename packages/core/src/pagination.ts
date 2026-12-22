import { z } from 'zod';
import { InvalidCursorError } from './errors.js';
import { isoTimestampSchema } from './schemas.js';
import type { IsoTimestamp, Page } from './types.js';

/**
 * Keyset position. The id breaks ties between identical timestamps, so paging
 * never skips or repeats rows.
 */
export interface CursorPosition {
  timestamp: IsoTimestamp;
  id: string;
}

const positionSchema = z.tuple([isoTimestampSchema, z.uuid().toLowerCase()]);

export function encodeCursor(position: CursorPosition): string {
  return `${position.timestamp}_${position.id}`;
}

export function decodeCursor(cursor: string | null | undefined): CursorPosition | null {
  if (cursor === null || cursor === undefined) return null;
  const parsed = positionSchema.safeParse(cursor.split('_'));
  if (!parsed.success) throw new InvalidCursorError();
  const [timestamp, id] = parsed.data;
  return { timestamp, id };
}

/** Builds a page from up to `limit + 1` ordered rows; the extra row signals another page. */
export function toPage<T>(
  rows: readonly T[],
  limit: number,
  position: (row: T) => CursorPosition,
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const hasMore = rows.length > limit && last !== undefined;
  return { items, nextCursor: hasMore ? encodeCursor(position(last)) : null };
}

export type SortDirection = 'asc' | 'desc';

/** In-memory equivalent of the database's keyset pagination, used by the mock adapters. */
export function paginateInMemory<T>(
  rows: readonly T[],
  query: { limit: number; cursor?: string | null | undefined },
  direction: SortDirection,
  position: (row: T) => CursorPosition,
): Page<T> {
  const sign = direction === 'asc' ? 1 : -1;
  const compare = (a: CursorPosition, b: CursorPosition): number => {
    if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -sign : sign;
    if (a.id !== b.id) return a.id < b.id ? -sign : sign;
    return 0;
  };
  const after = decodeCursor(query.cursor);
  const remaining = rows
    .filter((row) => after === null || compare(position(row), after) > 0)
    .sort((a, b) => compare(position(a), position(b)));
  return toPage(remaining, query.limit, position);
}
