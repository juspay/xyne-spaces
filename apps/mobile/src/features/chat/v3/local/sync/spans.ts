export type Span = { fromAt: number; toAt: number };
/** A span to record. `deleteTo` ends the deletion of missing rows earlier than the span ends. */
export type ConfirmedSpan = Span & { deleteTo?: number };
export type PageKind = 'latest' | 'older' | 'newer';

/** Rows asked for per Zero query. */
export const LATEST_LIMIT = 50;
export const PAGE_LIMIT = 25;

/**
 * The span a complete Zero page confirms (see the table in the design doc), or null.
 * A full page leaves its boundary ms out: a row sharing that ms may not have been returned.
 * `from` is the page's start cursor (older and newer pages only). A newer page starts after
 * `from` but may also hold rows at `from` (the start row has no id, so Zero's exclusive start
 * lets that ms through), maybe not all of them: its span starts at `from + 1` either way. The
 * read side asks from one ms before the row it holds, so the span starts at that row, and
 * consecutive newer pages touch and merge.
 * Only the first complete answer may prove the start or end of history by being short:
 * a later live update can be short only until Zero refills the limit, so it counts as full.
 * A span reaching `now` ends at the newest row at the latest (the server's clock may be ahead
 * of ours), and deletes only up to that row: a later row is newer than the answer, not missing.
 */
export function confirmedSpan(
  kind: PageKind,
  createdAts: readonly number[],
  limit: number,
  from: number,
  now: number,
  firstAnswer: boolean,
): ConfirmedSpan | null {
  const full = createdAts.length >= limit || !firstAnswer;
  const oldest = Math.min(...createdAts);
  const newest = Math.max(...createdAts);
  const reachesNow = createdAts.length > 0 ? { deleteTo: newest } : {};
  let span: ConfirmedSpan;
  if (kind === 'latest') {
    span = { fromAt: full ? oldest + 1 : 0, toAt: Math.max(now, newest), ...reachesNow };
  } else if (kind === 'older') span = { fromAt: full ? oldest + 1 : 0, toAt: from };
  else if (full) span = { fromAt: from + 1, toAt: newest - 1 };
  else span = { fromAt: from + 1, toAt: Math.max(now, newest), ...reachesNow };
  return span.fromAt <= span.toAt ? span : null;
}

/** A whole history (a thread), through the later of `now` and its newest row. */
export function wholeSpan(createdAts: readonly number[], now: number): ConfirmedSpan {
  const newest = Math.max(...createdAts);
  return createdAts.length > 0
    ? { fromAt: 0, toAt: Math.max(now, newest), deleteTo: newest }
    : { fromAt: 0, toAt: now };
}

/**
 * Guards against a view that still holds rows of a previous page request. A newer page may hold
 * rows at `from` (see `confirmedSpan`), so only a row before it is foreign.
 */
export const fitsPage = (kind: PageKind, from: number, createdAts: readonly number[]): boolean =>
  kind === 'older'
    ? createdAts.every(at => at <= from)
    : kind === 'newer'
      ? createdAts.every(at => at >= from)
      : true;
