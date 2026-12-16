/**
 * Rules the DM list and the activity feed share when Chat V3 shows their stored rows. Pure, so the
 * heavy list hooks take them without importing Chat V3.
 */

/**
 * Whether an answer is the server's (live) rather than a cached copy: unknown counts as cached.
 * `live` (Zero's answer is complete) decides when given: a query without cursor paging keeps
 * reporting `cache` once a cache exists, and reports `fresh` before Zero answers when there is
 * none (offline, Zero's rows are then not the whole list).
 */
export const isLiveAnswer = (
  meta: { source: 'cache' | 'fresh'; live?: boolean } | undefined,
): boolean => meta?.live ?? meta?.source === 'fresh';

/**
 * Chat V3: the rows of a `useQuery` answer that a stored list takes as the server's, or none: not
 * before it is complete, and not the HTTP fallback's cached copy. `useQuery` serves that copy over
 * Zero's answer while its newest row is newer than Zero's, which is just when that row has gone
 * since (a draft sent, a scheduled message sent now), so it still holds rows the server dropped.
 */
export const settledRows = <T>(rows: T, complete: boolean, cachedCopy: boolean): T | undefined =>
  complete && !cachedCopy ? rows : undefined;

/**
 * Chat V3: an empty list with no live answer yet (nothing stored, offline or before the server
 * answers) is still loading, not empty. With V3 off, as before (false).
 */
export const awaitsAnswer = (isV3: boolean, shown: number, isLive: boolean): boolean =>
  isV3 && shown === 0 && !isLive;

/**
 * Pages one load-more may fetch while each brings only rows already shown (the stored rows run
 * ahead of Zero's cursor); the next load-more goes on from where it stopped.
 */
export const MAX_SHOWN_ONLY_PAGES = 3;

/**
 * Whether a load-more fetches another page: the last brought no new row and was not the end, and,
 * while stored rows are shown (`capped`), it has fetched fewer than MAX_SHOWN_ONLY_PAGES pages.
 */
export const walksOn = (walk: {
  fetched: number;
  broughtNew: boolean;
  atEnd: boolean;
  capped: boolean;
}): boolean =>
  !walk.broughtNew && !walk.atEnd && (!walk.capped || walk.fetched < MAX_SHOWN_ONLY_PAGES);
