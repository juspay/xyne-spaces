/**
 * The conversation's dates and times, in one way of writing: "9:49 am" and
 * "12 Oct", in the device's zone.
 */

import { format } from 'date-fns';

/** date-fns patterns: a 12-hour clock with a lower-case meridiem, and day before month. */
const CLOCK_PATTERN = 'h:mm aaa';
const DAY_MONTH_PATTERN = 'd MMM';

export const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;
/** From a week out, a short relative time reads as a date. */
const DAYS_BEFORE_DATE = 7;

/** "2:22 PM" -> "2:22 pm". The paint rows format with an upper-case meridiem. */
export function lowerMeridiem(timeLabel: string): string {
  return timeLabel.replace(
    /\s?(AM|PM)$/,
    (_match, meridiem: string) => ` ${meridiem.toLowerCase()}`,
  );
}

/** "9:49 am", as `lowerMeridiem` writes a paint row's time. */
export function clockLabel(date: Date): string {
  return format(date, CLOCK_PATTERN);
}

/** "12 Oct". */
export function dayMonthOf(date: Date): string {
  return format(date, DAY_MONTH_PATTERN);
}

/** "12 Oct" this year, "12 Oct 2027" in another. */
export function dayMonthYearOf(date: Date, now: Date): string {
  const day = dayMonthOf(date);
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

/**
 * How long ago something happened, in a few characters: "now", "10m ago",
 * "1h ago", "3d ago", then a date ("22 Sep") from a week out.
 *
 * `nowMs` is passed in so the function is pure. A time ahead of now (clock
 * skew) reads as "now". Zero or missing reads as empty.
 */
export function formatShortRelative(timestampMs: number | undefined, nowMs: number): string {
  if (!timestampMs) return '';
  const elapsed = nowMs - timestampMs;

  if (elapsed < MS_PER_MINUTE) return 'now';
  if (elapsed < MS_PER_HOUR) return `${Math.floor(elapsed / MS_PER_MINUTE)}m ago`;
  if (elapsed < MS_PER_DAY) return `${Math.floor(elapsed / MS_PER_HOUR)}h ago`;
  if (elapsed < DAYS_BEFORE_DATE * MS_PER_DAY) return `${Math.floor(elapsed / MS_PER_DAY)}d ago`;

  return dayMonthOf(new Date(timestampMs));
}
