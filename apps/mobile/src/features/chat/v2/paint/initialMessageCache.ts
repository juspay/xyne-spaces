import { parseInitialMessageMd, type InitialMessageSummary } from '@xyne/shared';

// Enough for every row a chat list and an open thread keep drawn.
const CACHE_LIMIT = 2000;
const summaryByMd = new Map<string, InitialMessageSummary | null>();

/**
 * `parseInitialMessageMd`, parsed once per distinct message markdown: a row's
 * paint, its state and its composer all read the same message. The summary is
 * shared between callers, so it is read-only.
 */
export function parseInitialMessageMdCached(
  md: string | null | undefined,
): Readonly<InitialMessageSummary> | null {
  if (!md) return null;
  const cached = summaryByMd.get(md);
  if (cached !== undefined) {
    // Re-insert so insertion order is recency: the least recently read goes first.
    summaryByMd.delete(md);
    summaryByMd.set(md, cached);
    return cached;
  }
  const summary = parseInitialMessageMd(md);
  if (summaryByMd.size >= CACHE_LIMIT) {
    const oldest = summaryByMd.keys().next().value;
    if (oldest !== undefined) summaryByMd.delete(oldest);
  }
  summaryByMd.set(md, summary);
  return summary;
}
