import type { ChatDb } from './db/open';

export type Page = { rows: unknown[]; gapBefore: boolean; gapAfter: boolean };
type Cursor = { createdAt: number; id: string };

const pick = (db: ChatDb, where: string, params: unknown[], desc: boolean, limit: number) => {
  const order = desc ? 'DESC' : 'ASC';
  const found = db.read(
    `SELECT id, createdAt, json FROM items WHERE scope=? ${where} ORDER BY createdAt ${order}, id ${order} LIMIT ?`,
    [...params, limit],
  );
  return desc ? found.reverse() : found;
};

// A side has a gap unless the edge row lies in a confirmed span that reaches past it (or to the start).
function toPage(db: ChatDb, scope: string, found: ReturnType<typeof pick>): Page {
  const rows = found.map(r => JSON.parse(String(r['json'])) as unknown);
  if (found.length === 0) return { rows, gapBefore: true, gapAfter: true };
  const first = Number(found[0]?.['createdAt']);
  const last = Number(found[found.length - 1]?.['createdAt']);
  const span = (at: number) =>
    db.read('SELECT fromAt, toAt FROM ranges WHERE scope=? AND fromAt<=? AND toAt>=?', [
      scope,
      at,
      at,
    ])[0];
  const a = span(first);
  const b = span(last);
  return {
    rows,
    gapBefore: !a || (Number(a['fromAt']) > 0 && first <= Number(a['fromAt'])),
    gapAfter: !b || last >= Number(b['toAt']),
  };
}

export const readLatest = (db: ChatDb, scope: string, limit: number): Page =>
  toPage(db, scope, pick(db, '', [scope], true, limit));

export const readOlder = (db: ChatDb, scope: string, before: Cursor, limit: number): Page =>
  toPage(
    db,
    scope,
    pick(
      db,
      'AND (createdAt<? OR (createdAt=? AND id<?))',
      [scope, before.createdAt, before.createdAt, before.id],
      true,
      limit,
    ),
  );

export const readNewer = (db: ChatDb, scope: string, after: Cursor, limit: number): Page =>
  toPage(
    db,
    scope,
    pick(
      db,
      'AND (createdAt>? OR (createdAt=? AND id>?))',
      [scope, after.createdAt, after.createdAt, after.id],
      false,
      limit,
    ),
  );

/** Half the limit at or before createdAt, the rest after it. */
export function readAround(db: ChatDb, scope: string, createdAt: number, limit: number): Page {
  const older = pick(db, 'AND createdAt<=?', [scope, createdAt], true, Math.ceil(limit / 2));
  const newer = pick(db, 'AND createdAt>?', [scope, createdAt], false, Math.floor(limit / 2));
  return toPage(db, scope, [...older, ...newer]);
}
