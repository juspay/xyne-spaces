import { differenceInCalendarDays, format } from 'date-fns';

import { dayMonthYearOf } from './message-time';

/** A card list's section of one day's items. */
export type DaySection<T> = { key: string; label: string; items: T[] };

/** "Today", "Yesterday", then "Mon 14 Dec", with its year once it is not this year's. */
export const dayLabel = (at: number, now: number): string => {
  const days = differenceInCalendarDays(now, at);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return `${format(at, 'EEE')} ${dayMonthYearOf(new Date(at), new Date(now))}`;
};

/**
 * The day every thread message shows before its time, as Slack's does, so the
 * thread needs no date rows: nothing today, then "Yesterday", the weekday
 * within the week ("Wednesday"), the date ("Dec 16"), and the year once it is
 * not this year's. Days are the viewer's local ones.
 */
export const threadDayWords = (at: number, now: number): string | undefined => {
  const days = differenceInCalendarDays(now, at);
  if (days <= 0) return undefined;
  if (days === 1) return 'Yesterday';
  if (days < 7) return format(at, 'EEEE');
  return format(
    at,
    new Date(at).getFullYear() === new Date(now).getFullYear() ? 'MMM d' : 'MMM d, yyyy',
  );
};

/** Items (already sorted, newest first) by the day of `at`. */
export const groupByDay = <T>(
  items: readonly T[],
  at: (item: T) => number,
  now: number,
): DaySection<T>[] => {
  const sections: DaySection<T>[] = [];
  for (const item of items) {
    const time = at(item);
    const key = format(time, 'yyyy-MM-dd');
    const last = sections[sections.length - 1];
    if (last?.key === key) {
      last.items.push(item);
      continue;
    }
    sections.push({ key, label: dayLabel(time, now), items: [item] });
  }
  return sections;
};
