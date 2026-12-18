/**
 * Shared opaque cursor pagination helpers (lib/platform/cursor.ts).
 *
 * Every list endpoint encodes an opaque base64url token carrying the
 * sort key plus the row's unique `id` as a tiebreaker so rows sharing
 * the same timestamp are never dropped or repeated across page boundaries.
 *
 * Malformed cursors decode to `null` (falling back to page 1) so a
 * stale or hand-edited bookmark never turns into a 400 error.
 */

export interface KeyCursor {
  ts: string;
  id: string;
}

export function toIsoString(v: string | Date): string {
  return typeof v === 'string' ? v : v.toISOString();
}

export function encodeCursorPayload(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursorPayload(
  raw: string | null | undefined,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function encodeKeyCursor(cursor: {
  ts: string | Date;
  id: string;
}): string {
  return encodeCursorPayload({
    ts: toIsoString(cursor.ts),
    id: cursor.id,
  });
}

export function decodeKeyCursor(
  raw: string | null | undefined,
): KeyCursor | null {
  const obj = decodeCursorPayload(raw);
  if (!obj) return null;
  const ts = obj.ts;
  const id = obj.id;
  if (typeof ts !== 'string' || ts.length === 0) return null;
  if (typeof id !== 'string' || id.length === 0) return null;
  return { ts, id };
}

/**
 * Total sort on `(ts, id)` in `'asc'` or `'desc'` direction.
 */
export function sortByKeyCursor<T>(
  rows: readonly T[],
  getTs: (row: T) => string | Date,
  getId: (row: T) => string,
  direction: 'asc' | 'desc',
): T[] {
  const sign = direction === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const aIso = toIsoString(getTs(a));
    const bIso = toIsoString(getTs(b));
    if (aIso !== bIso) return (aIso < bIso ? -1 : 1) * sign;
    const aId = getId(a);
    const bId = getId(b);
    if (aId === bId) return 0;
    return (aId < bId ? -1 : 1) * sign;
  });
}

/**
 * Filter an already-sorted list to rows strictly after `cursor` in the
 * same `(ts, id)` total order, then slice `limit` items and compute `nextCursor`.
 */
export function paginateByKeyCursor<T>(args: {
  rows: readonly T[];
  cursor: string | null | undefined;
  limit: number;
  direction: 'asc' | 'desc';
  getTs: (row: T) => string | Date;
  getId: (row: T) => string;
}): { items: T[]; nextCursor: string | null } {
  const { rows, cursor, limit, direction, getTs, getId } = args;
  const ordered = sortByKeyCursor(rows, getTs, getId, direction);
  const decoded = decodeKeyCursor(cursor);
  const afterCursor = decoded
    ? ordered.filter((row) => {
        const iso = toIsoString(getTs(row));
        if (iso !== decoded.ts) {
          return direction === 'desc' ? iso < decoded.ts : iso > decoded.ts;
        }
        const id = getId(row);
        return direction === 'desc' ? id < decoded.id : id > decoded.id;
      })
    : ordered;
  const items = afterCursor.slice(0, limit);
  const hasMore = afterCursor.length > limit;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeKeyCursor({ ts: getTs(last), id: getId(last) })
      : null;
  return { items, nextCursor };
}
