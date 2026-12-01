import { dayMonthOf } from './message-time';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const DAYS_BEFORE_DATE = 7;

/**
 * How long ago something happened, in a few characters: "now", "10m ago",
 * "1h ago", "3d ago", then a date ("22 Sep") from a week out.
 *
 * `nowMs` is passed in so the function is pure. A time ahead of now (clock
 * skew) reads as "now". Zero or missing reads as empty.
 */
export function formatShortRelative(timestampMs: number, nowMs: number): string {
  if (!timestampMs) return '';
  const elapsed = nowMs - timestampMs;

  if (elapsed < MS_PER_MINUTE) return 'now';
  if (elapsed < MS_PER_HOUR) return `${Math.floor(elapsed / MS_PER_MINUTE)}m ago`;
  if (elapsed < MS_PER_DAY) return `${Math.floor(elapsed / MS_PER_HOUR)}h ago`;
  if (elapsed < DAYS_BEFORE_DATE * MS_PER_DAY) return `${Math.floor(elapsed / MS_PER_DAY)}d ago`;

  return dayMonthOf(new Date(timestampMs));
}
