/**
 * Android's field reports `onChangeText('')` as a value we write lands, a
 * moment before the written text. Within this long of a non-empty write, an
 * empty report waits `NATIVE_EMPTY_ECHO_GRACE_MS` for the text to follow.
 */
export const NATIVE_EMPTY_ECHO_WINDOW_MS = 1000;
export const NATIVE_EMPTY_ECHO_GRACE_MS = 80;

type EmptyReport = {
  /** What the field just reported. */
  next: string;
  /** The text the composer holds before this report. */
  currentText: string;
  /** When we last wrote a non-empty value into the field (ms), 0 for never. */
  lastWriteAt: number;
  now: number;
};

/**
 * Whether a report should wait out the grace period rather than commit now:
 * an empty report that would clear text, soon after we wrote some. Committed
 * at once it flips Send to the mic and back; a real clear lands a beat late.
 */
export function shouldDeferEmptyReport({
  next,
  currentText,
  lastWriteAt,
  now,
}: EmptyReport): boolean {
  return (
    next.length === 0 &&
    currentText.trim().length > 0 &&
    now - lastWriteAt < NATIVE_EMPTY_ECHO_WINDOW_MS
  );
}
