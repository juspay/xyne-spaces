/**
 * App-desk resume cursors: how far a history pull of one date range has got,
 * saved after every page. The next slice of the pull continues from it, and so
 * does a later fetch of the exact same range after the pull stopped (throttled,
 * failed, killed). A pull that finishes removes its entry.
 *
 * They live in `external_sources.lastSyncCursor`, a column every source type
 * uses for its own purpose — a Gmail live-sync historyId, an Outlook
 * receivedDateTime, a review-sync timestamp. Only an app-desk source stores the
 * JSON map below there, so every function here checks the source type itself
 * rather than trusting callers to: reads of another type see nothing, and
 * writes to one are refused (under the row lock — see
 * updateSourceSyncCursorLocked).
 *
 * Shape: `{ "<startDate>|<endDate>": ExportResumeCursor, ... }`, one entry per
 * unfinished range, at most MAX_RESUME_WINDOWS.
 */

import type { ExternalSource } from '@prisma/client';
import { updateSourceSyncCursorLocked } from '@/bypassAcl/emailFetchServices';

const APP_DESK_SOURCE_TYPE = 'app-desk';

/** Upper bound on concurrently parked windows per source; the oldest is evicted. */
export const MAX_RESUME_WINDOWS = 5;

export interface ExportResumeCursor {
  /** Opaque export cursor (cursor mode) or decimal offset (offset mode) of the next unfetched page. */
  cursor: string;
  /** Pages ingested in this window across all resumed runs. */
  pageCount: number;
  /**
   * What the pull has done so far, so the slice that finishes it reports the
   * whole pull. Message failures are kept here rather than retried in place: a
   * finished pull clears the entry, so fetching the range again retries them.
   */
  totals?: ExportTotals;
  /** Epoch ms when the cursor was saved — eviction ordering. */
  parkedAt: number;
  /** Which pagination mode produced `cursor`. */
  mode?: 'cursor' | 'offset';
}

export interface ExportTotals {
  processed: number;
  newTickets: number;
  skipped: number;
  errorCount: number;
  /** The first few error messages, for the notification. */
  errors: string[];
}

type ResumeCursorMap = Record<string, ExportResumeCursor>;
type CursorSource = Pick<ExternalSource, 'sourceType' | 'lastSyncCursor'>;

/** Key under which a window's cursor is parked. ISO dates never contain '|'. */
const windowKey = (startDate: string, endDate: string): string => `${startDate}|${endDate}`;

/** A parked-cursor map; a missing or unreadable value reads as empty. */
function parseCursorMap(raw: string | null): ResumeCursorMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as ResumeCursorMap)
      : {};
  } catch {
    return {};
  }
}

/** The source's parked windows — always empty for a source that isn't app-desk. */
function parkedWindowsOf(source: CursorSource): ResumeCursorMap {
  return source.sourceType === APP_DESK_SOURCE_TYPE ? parseCursorMap(source.lastSyncCursor) : {};
}

/**
 * Read-modify-write of an app-desk source's map under the row lock. `mutate`
 * edits the map in place and returns whether it changed. Throws for a source
 * that is missing or not app-desk, so nothing can write a map over another
 * source type's live cursor.
 */
async function updateParkedWindows(
  sourceId: string,
  mutate: (map: ResumeCursorMap) => boolean,
): Promise<void> {
  const applied = await updateSourceSyncCursorLocked(sourceId, APP_DESK_SOURCE_TYPE, current => {
    const map = parseCursorMap(current);
    if (!mutate(map)) return undefined;
    return Object.keys(map).length > 0 ? JSON.stringify(map) : null;
  });
  if (!applied) {
    throw new Error(`source ${sourceId} is missing or not an app-desk source — resume cursors not touched`);
  }
}

/** The parked cursor for exactly this window, or null. */
export function readParkedWindow(
  source: CursorSource,
  startDate: string,
  endDate: string,
): ExportResumeCursor | null {
  const entry = parkedWindowsOf(source)[windowKey(startDate, endDate)];
  if (!entry?.cursor) return null;
  return {
    cursor: entry.cursor,
    pageCount: entry.pageCount ?? 0,
    ...(entry.totals && { totals: entry.totals }),
    parkedAt: entry.parkedAt ?? 0,
    ...(entry.mode && { mode: entry.mode }),
  };
}

/**
 * Park a window's cursor, evicting the oldest beyond MAX_RESUME_WINDOWS.
 * Resolves to how many windows are parked afterwards.
 */
export async function parkWindow(
  sourceId: string,
  startDate: string,
  endDate: string,
  resume: ExportResumeCursor,
): Promise<number> {
  let parkedWindows = 0;
  await updateParkedWindows(sourceId, map => {
    map[windowKey(startDate, endDate)] = resume;
    while (Object.keys(map).length > MAX_RESUME_WINDOWS) {
      let oldestKey = '';
      let oldestParkedAt = Infinity;
      for (const [key, entry] of Object.entries(map)) {
        if (entry.parkedAt < oldestParkedAt) {
          oldestParkedAt = entry.parkedAt;
          oldestKey = key;
        }
      }
      // A malformed entry (no parkedAt) must not wedge the loop — evict
      // anything rather than spin on a delete that never matches.
      if (!oldestKey) oldestKey = Object.keys(map)[0];
      delete map[oldestKey];
    }
    parkedWindows = Object.keys(map).length;
    return true;
  });
  return parkedWindows;
}

/**
 * Drop one window's parked cursor. Resolves to whether there was one. A later
 * fetch of that range then starts from page one.
 */
export async function removeParkedWindow(
  sourceId: string,
  startDate: string,
  endDate: string,
): Promise<boolean> {
  let removed = false;
  await updateParkedWindows(sourceId, map => {
    const key = windowKey(startDate, endDate);
    if (!(key in map)) return false;
    delete map[key];
    removed = true;
    return true;
  });
  return removed;
}
