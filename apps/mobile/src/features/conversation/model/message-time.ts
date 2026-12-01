/**
 * The conversation's dates and times, in one way of writing: "9:49 am" and
 * "12 Oct", in the device's zone.
 */

import { format } from 'date-fns';

/** date-fns patterns: a 12-hour clock with a lower-case meridiem, and day before month. */
const CLOCK_PATTERN = 'h:mm aaa';
const DAY_MONTH_PATTERN = 'd MMM';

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
