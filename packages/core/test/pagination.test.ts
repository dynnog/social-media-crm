import { describe, expect, it } from 'vitest';
import {
  decodeCursor,
  encodeCursor,
  InvalidCursorError,
  paginateInMemory,
  stableId,
  type CursorPosition,
  type Page,
} from '../src/index.js';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const row = (timestamp: string, key: string): CursorPosition => ({ timestamp, id: stableId('post', key) });
const rows = [row(T1, 'a'), row(T2, 'b'), row(T2, 'c'), row(T2, 'd'), row(T1, 'e')];

describe('cursors', () => {
  it('round-trips', () => {
    const position = row(T1, 'a');
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it('treats a missing cursor as the start', () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor(undefined)).toBeNull();
  });

  it.each(['', 'garbage', `${T1}_not-a-uuid`, `yesterday_${stableId('post', 'a')}`, `${T1}_`])(
    'rejects %j',
    (cursor) => {
      expect(() => decodeCursor(cursor)).toThrow(InvalidCursorError);
    },
  );
});

describe('paginateInMemory', () => {
  it.each(['asc', 'desc'] as const)('visits tied rows exactly once, %s', (direction) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<CursorPosition> = paginateInMemory(rows, { limit: 1, cursor }, direction, (r) => r);
      seen.push(...page.items.map((r) => `${r.timestamp}_${r.id}`));
      cursor = page.nextCursor;
    } while (cursor);

    const ascending = rows.map((r) => `${r.timestamp}_${r.id}`).sort();
    expect(seen).toEqual(direction === 'asc' ? ascending : ascending.reverse());
  });

  it('returns an empty last page for no rows', () => {
    expect(paginateInMemory([], { limit: 5 }, 'desc', () => row(T1, 'a'))).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});
