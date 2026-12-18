import type { MarkedItem, MarkedItemType, RecordedSpan } from '../utils/call-detail-format';

/** A recorded stretch, as a share of the call's length. */
export type TrackSegment = { recordingId: string; start: number; width: number };

/** A mark on the track, as a share of the call's length. */
export type TrackMark = MarkedItem & { at: number };

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Where `seconds` falls along a call `spanSeconds` long, from 0 to 1. */
export function trackFraction(seconds: number, spanSeconds: number): number {
  return spanSeconds > 0 ? clamp01(seconds / spanSeconds) : 0;
}

export function trackSegments(spans: readonly RecordedSpan[], spanSeconds: number): TrackSegment[] {
  return spans.map(span => {
    const start = trackFraction(span.startSeconds, spanSeconds);
    const end = trackFraction(span.endSeconds, spanSeconds);
    return { recordingId: span.recordingId, start, width: Math.max(0, end - start) };
  });
}

export function trackMarks(items: readonly MarkedItem[], spanSeconds: number): TrackMark[] {
  return items.map(item => ({ ...item, at: trackFraction(item.timestampSeconds, spanSeconds) }));
}

/** Seconds recorded in all, across every part. */
export function recordedSeconds(spans: readonly RecordedSpan[]): number {
  return spans.reduce((sum, span) => sum + Math.max(0, span.endSeconds - span.startSeconds), 0);
}

/**
 * The part to play for a moment: the one that holds it, else the next one
 * after it, else the last. Null when nothing was recorded.
 */
export function recordingIndexAt(spans: readonly RecordedSpan[], seconds: number): number | null {
  if (spans.length === 0) return null;
  const holding = spans.findIndex(s => seconds >= s.startSeconds && seconds <= s.endSeconds);
  if (holding >= 0) return holding;
  const next = spans.findIndex(s => s.startSeconds > seconds);
  return next >= 0 ? next : spans.length - 1;
}

/** The mark to show first: the first decision, else the first mark. */
export function firstMarkIndex(items: readonly MarkedItem[]): number | null {
  if (items.length === 0) return null;
  const decision = items.findIndex(item => item.type === 'decision');
  return decision >= 0 ? decision : 0;
}

export const MARK_LABEL: Record<MarkedItemType, string> = {
  decision: 'Decision',
  action: 'Action item',
  moment: 'Marked moment',
};
