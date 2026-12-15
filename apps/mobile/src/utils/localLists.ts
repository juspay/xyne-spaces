/**
 * Rules the DM list and the activity feed share when Chat V3 shows their stored rows. Pure, so the
 * heavy list hooks take them without importing Chat V3.
 */

/**
 * Whether an answer is the server's (live) rather than a cached copy: unknown counts as cached.
 * A query without cursor paging keeps reporting `cache` once a cache exists, even after Zero's
 * answer is complete, so its `live` flag counts too.
 */
export const isLiveAnswer = (
  meta: { source: 'cache' | 'fresh'; live?: boolean } | undefined,
): boolean => meta?.source === 'fresh' || meta?.live === true;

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
