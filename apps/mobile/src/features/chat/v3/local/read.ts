import type { ChatDb, Row } from './db/open';

export type Page = { rows: unknown[]; gapBefore: boolean; gapAfter: boolean };
export type Cursor = { createdAt: number; id: string };

const pick = (
  db: ChatDb,
  where: string,
  params: unknown[],
  desc: boolean,
  limit: number,
): Row[] => {
  const order = desc ? 'DESC' : 'ASC';
  const found = db.read(
    `SELECT id, createdAt, json FROM items WHERE scope=? ${where} ORDER BY createdAt ${order}, id ${order} LIMIT ?`,
    [...params, limit],
  );
  return desc ? found.reverse() : found;
};

const spanAt = (db: ChatDb, scope: string, at: number): Row | undefined =>
  db.read('SELECT fromAt, toAt FROM ranges WHERE scope=? AND fromAt<=? AND toAt>=?', [
    scope,
    at,
    at,
  ])[0];

// A span leaves its boundary ms out, so the row just past each end still belongs to the stretch.
const lowOf = (span: Row): number => Math.max(0, Number(span['fromAt']) - 1);
const highOf = (span: Row): number => Number(span['toAt']) + 1;

// Parsed rows by scope and id, kept while their stored JSON is the same string: an unchanged row
// is then the same object after a re-read, and what is built from it can be reused.
const MAX_SCOPES = 6;
const MAX_ROWS_PER_SCOPE = 3000;
const parsed = new Map<string, Map<string, { json: string; value: unknown }>>();

/** Sign-out or owner change: the previous database's rows are not kept in memory. */
export const forgetParsed = (): void => parsed.clear();

function parseRows(scope: string, found: Row[]): unknown[] {
  let rows = parsed.get(scope);
  if (rows) {
    parsed.delete(scope); // most recently read last
  } else {
    rows = new Map();
    if (parsed.size >= MAX_SCOPES) parsed.delete(parsed.keys().next().value as string);
  }
  parsed.set(scope, rows);
  if (rows.size > MAX_ROWS_PER_SCOPE) rows.clear();
  return found.map(r => {
    const id = String(r['id']);
    const json = String(r['json']);
    const hit = rows.get(id);
    if (hit?.json === json) return hit.value;
    const value = JSON.parse(json) as unknown;
    rows.set(id, { json, value });
    return value;
  });
}

/** `next`'s rows are the same objects, in order, with the same gaps: keep the page callers already hold. */
export const reuseIfSame = (prev: Page, next: Page): Page =>
  prev.gapBefore === next.gapBefore &&
  prev.gapAfter === next.gapAfter &&
  prev.rows.length === next.rows.length &&
  prev.rows.every((r, i) => r === next.rows[i])
    ? prev
    : next;

// A side has a gap unless the edge row lies in a confirmed span that reaches past it (or to the start).
function toPage(db: ChatDb, scope: string, found: Row[]): Page {
  const rows = parseRows(scope, found);
  if (found.length === 0) return { rows, gapBefore: true, gapAfter: true };
  const first = Number(found[0]?.['createdAt']);
  const last = Number(found[found.length - 1]?.['createdAt']);
  const a = spanAt(db, scope, first);
  const b = spanAt(db, scope, last);
  return {
    rows,
    gapBefore: !a || (Number(a['fromAt']) > 0 && first <= Number(a['fromAt'])),
    gapAfter: !b || last >= Number(b['toAt']),
  };
}

// Reads never cross a gap: they stay inside the span of the row they start from.
export function readLatest(db: ChatDb, scope: string, limit: number): Page {
  const newest = pick(db, '', [scope], true, 1)[0];
  const span = newest && spanAt(db, scope, Number(newest['createdAt']));
  return toPage(
    db,
    scope,
    span
      ? pick(db, 'AND createdAt>=?', [scope, lowOf(span)], true, limit)
      : pick(db, '', [scope], true, limit),
  );
}

/**
 * The newest rows from `low` on, so the window grows as messages arrive instead of dropping its
 * oldest row. Null when the newest row's span starts after `low`: a gap opened, so the rows from
 * it are not one stretch. The newest row may have no span (a row still encrypted was not
 * confirmed, or Zero is suspect): the rows from `low` are read then too, as `readLatest` reads
 * the newest rows without a span, with no more promise that they are one stretch.
 */
export function readLatestFrom(db: ChatDb, scope: string, low: Cursor, limit: number): Page | null {
  const newest = pick(db, '', [scope], true, 1)[0];
  const span = newest && spanAt(db, scope, Number(newest['createdAt']));
  if (span && low.createdAt < lowOf(span)) return null;
  return toPage(
    db,
    scope,
    pick(
      db,
      'AND (createdAt>? OR (createdAt=? AND id>=?))',
      [scope, low.createdAt, low.createdAt, low.id],
      true,
      limit,
    ),
  );
}

export function readOlder(db: ChatDb, scope: string, before: Cursor, limit: number): Page {
  const span = spanAt(db, scope, before.createdAt);
  if (!span) return toPage(db, scope, []);
  return toPage(
    db,
    scope,
    pick(
      db,
      'AND (createdAt<? OR (createdAt=? AND id<?)) AND createdAt>=?',
      [scope, before.createdAt, before.createdAt, before.id, lowOf(span)],
      true,
      limit,
    ),
  );
}

export function readNewer(db: ChatDb, scope: string, after: Cursor, limit: number): Page {
  const span = spanAt(db, scope, after.createdAt);
  if (!span) return toPage(db, scope, []);
  return toPage(
    db,
    scope,
    pick(
      db,
      'AND (createdAt>? OR (createdAt=? AND id>?)) AND createdAt<=?',
      [scope, after.createdAt, after.createdAt, after.id, highOf(span)],
      false,
      limit,
    ),
  );
}

/** Half the limit at or before createdAt, the rest after it; empty unless createdAt is in a span. */
export function readAround(db: ChatDb, scope: string, createdAt: number, limit: number): Page {
  const span = spanAt(db, scope, createdAt);
  if (!span) return toPage(db, scope, []);
  const bounds = [lowOf(span), highOf(span)];
  const older = pick(
    db,
    'AND createdAt<=? AND createdAt>=?',
    [scope, createdAt, bounds[0]],
    true,
    Math.ceil(limit / 2),
  );
  const newer = pick(
    db,
    'AND createdAt>? AND createdAt<=?',
    [scope, createdAt, bounds[1]],
    false,
    Math.floor(limit / 2),
  );
  return toPage(db, scope, [...older, ...newer]);
}

/** Rows from `low` through `high` (the newest stored when high is null), newest kept past `limit`. */
export function readRange(
  db: ChatDb,
  scope: string,
  low: Cursor,
  high: Cursor | null,
  limit: number,
): Page {
  const from = '(createdAt>? OR (createdAt=? AND id>=?))';
  const to = ' AND (createdAt<? OR (createdAt=? AND id<=?))';
  const params: unknown[] = [scope, low.createdAt, low.createdAt, low.id];
  if (high) params.push(high.createdAt, high.createdAt, high.id);
  return toPage(db, scope, pick(db, `AND ${from}${high ? to : ''}`, params, true, limit));
}

/** True when no stored row of the scope comes after `last`. */
export function readIsNewest(db: ChatDb, scope: string, last: Cursor): boolean {
  return (
    db.read(
      'SELECT 1 FROM items WHERE scope=? AND (createdAt>? OR (createdAt=? AND id>?)) LIMIT 1',
      [scope, last.createdAt, last.createdAt, last.id],
    ).length === 0
  );
}

/** True when the rows before `first` (all rows when null) are known to be none. */
export function readReachedStart(db: ChatDb, scope: string, first: Cursor | null): boolean {
  const zero = db.read('SELECT toAt FROM ranges WHERE scope=? AND fromAt=0', [scope])[0];
  if (!zero) return false;
  if (!first) return true;
  if (first.createdAt > Number(zero['toAt'])) return false;
  return (
    db.read(
      'SELECT 1 FROM items WHERE scope=? AND (createdAt<? OR (createdAt=? AND id<?)) LIMIT 1',
      [scope, first.createdAt, first.createdAt, first.id],
    ).length === 0
  );
}
