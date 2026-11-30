/**
 * App-desk resume cursors: how far a history pull has got, saved after every
 * page. One that stopped partway (throttled, failed, killed) leaves its entry
 * behind, so rerunning the same window picks up there
 * instead of at page one.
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
 * stopped window, at most MAX_RESUME_WINDOWS.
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
   * Export messages read in this window across all resumed runs — new and
   * already-present alike. Shown in the fetch dialog; absent on older entries.
   */
  messageCount?: number;
  /** Epoch ms when the cursor was saved — eviction ordering, and the entry's version. */
  parkedAt: number;
  /** Which pagination mode produced `cursor`. */
  mode?: 'cursor' | 'offset';
}

/** A window whose last run stopped partway, as the fetch UI offers it for resume. */
export interface UnfinishedFetchWindow {
  /** Exactly the strings the run was started with — resending them resumes it. */
  startDate: string;
  endDate: string;
  pagesIngested: number;
  /** Export messages read so far; absent on windows parked before it was tracked. */
  messagesIngested?: number;
  /** ISO time the run stopped. */
  stoppedAt: string;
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

const stoppedAtOf = (entry: ExportResumeCursor): string =>
  new Date(Number.isFinite(entry.parkedAt) ? entry.parkedAt : 0).toISOString();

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
    ...(typeof entry.messageCount === 'number' && { messageCount: entry.messageCount }),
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
 * Drop one window's parked cursor. Resolves to whether there was one. Used when
 * a run finishes its window and when the user discards a stopped pull — a later
 * fetch of that range then starts from page one. With `expectedStoppedAt`, only
 * the progress the caller saw is dropped: a newer save is left alone.
 */
export async function removeParkedWindow(
  sourceId: string,
  startDate: string,
  endDate: string,
  expectedStoppedAt?: string,
): Promise<boolean> {
  let removed = false;
  await updateParkedWindows(sourceId, map => {
    const key = windowKey(startDate, endDate);
    if (!(key in map)) return false;
    if (expectedStoppedAt !== undefined && stoppedAtOf(map[key]) !== expectedStoppedAt) return false;
    delete map[key];
    removed = true;
    return true;
  });
  return removed;
}

/** Stopped pulls the fetch UI offers for resume, newest first. Empty unless app-desk. */
export function listUnfinishedWindows(source: CursorSource): UnfinishedFetchWindow[] {
  return Object.entries(parkedWindowsOf(source))
    .flatMap(([key, entry]) => {
      const sep = key.indexOf('|');
      if (sep <= 0 || !entry?.cursor) return [];
      return [
        {
          startDate: key.slice(0, sep),
          endDate: key.slice(sep + 1),
          pagesIngested: entry.pageCount ?? 0,
          ...(typeof entry.messageCount === 'number' && { messagesIngested: entry.messageCount }),
          stoppedAt: stoppedAtOf(entry),
        },
      ];
    })
    .sort((a, b) => b.stoppedAt.localeCompare(a.stoppedAt));
}
