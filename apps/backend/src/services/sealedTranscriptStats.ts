/** A sealed transcript's counts (python-agent transcription/sealed.py `transcript_stats`). */
export interface SealedTranscriptStats {
  entryCount: number;
  /** Numbered segments (after same-speaker consolidation); absent on objects sealed before it existed. */
  segmentCount?: number;
  speakerCount: number;
  charCount: number;
  durationSeconds: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
}

/**
 * The stats metadata is not authenticated (anyone who can write the object's metadata can set
 * it), so its counts are bounded by the object itself: every entry is a JSON object plus a
 * formatted and a numbered line in the sealed plaintext, far more than this many bytes each.
 */
export const SEALED_MIN_BYTES_PER_ENTRY = 16;
/** A hard ceiling on top (a call many hours long stays far below it). */
export const SEALED_MAX_ENTRIES = 100_000;

/**
 * `raw` (the object's stats metadata, parsed) as stats to act on. The counts drive dedup, the
 * "already processed" skips and the citation-segment list: non-negative integers, at most what an
 * object of `objectBytes` bytes can hold. `clamped`: a count was out of bounds.
 */
export function boundSealedTranscriptStats(
  raw: Partial<Record<keyof SealedTranscriptStats, unknown>>,
  objectBytes: number,
): { stats: SealedTranscriptStats; clamped: boolean } {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const maxCount = Math.min(SEALED_MAX_ENTRIES, Math.floor(objectBytes / SEALED_MIN_BYTES_PER_ENTRY));
  const count = (v: unknown) => Math.min(maxCount, Math.max(0, Math.floor(n(v))));
  const entryCount = count(raw.entryCount);
  const segmentCount = typeof raw.segmentCount === 'number' ? count(raw.segmentCount) : undefined;
  const clamped = entryCount !== raw.entryCount || (segmentCount !== undefined && segmentCount !== raw.segmentCount);
  return {
    clamped,
    stats: {
      entryCount,
      ...(segmentCount !== undefined ? { segmentCount } : {}),
      speakerCount: n(raw.speakerCount),
      charCount: n(raw.charCount),
      durationSeconds: n(raw.durationSeconds),
      firstTimestamp: typeof raw.firstTimestamp === 'number' ? raw.firstTimestamp : null,
      lastTimestamp: typeof raw.lastTimestamp === 'number' ? raw.lastTimestamp : null,
    },
  };
}
