export type Span = { fromAt: number; toAt: number };
export type PageKind = 'latest' | 'older' | 'newer';

/** Rows asked for per Zero query. */
export const LATEST_LIMIT = 50;
export const PAGE_LIMIT = 25;

/**
 * The span a complete Zero page confirms (see the table in the design doc), or null.
 * A full page leaves its boundary ms out: a row sharing that ms may not have been returned.
 * `from` is the page's start cursor (older and newer pages only).
 * Only the first complete answer may prove the start or end of history by being short:
 * a later live update can be short only until Zero refills the limit, so it counts as full.
 */
export function confirmedSpan(
  kind: PageKind,
  createdAts: readonly number[],
  limit: number,
  from: number,
  now: number,
  firstAnswer: boolean,
): Span | null {
  const full = createdAts.length >= limit || !firstAnswer;
  const oldest = Math.min(...createdAts);
  const newest = Math.max(...createdAts);
  let span: Span;
  if (kind === 'latest') span = { fromAt: full ? oldest + 1 : 0, toAt: now };
  else if (kind === 'older') span = { fromAt: full ? oldest + 1 : 0, toAt: from };
  // A newer page is strictly after `from`: the row at `from` was not asked for.
  else span = { fromAt: from + 1, toAt: full ? newest - 1 : now };
  return span.fromAt <= span.toAt ? span : null;
}

/** Guards against a view that still holds rows of a previous page request. */
export const fitsPage = (kind: PageKind, from: number, createdAts: readonly number[]): boolean =>
  kind === 'older'
    ? createdAts.every(at => at <= from)
    : kind === 'newer'
      ? createdAts.every(at => at > from)
      : true;
