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
