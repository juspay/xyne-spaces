export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** Birthdays run from 100 years back to a year ago: someone at least a year old. */
export const birthYears = (today: Date): { first: number; last: number } => ({
  first: today.getFullYear() - 100,
  last: today.getFullYear() - 1,
});

const daysInMonth = (year: number, month: number): number => new Date(year, month + 1, 0).getDate();

/**
 * The months and days a birthday in `year` (and `month`) may take: all of them,
 * except in the latest year, which stops at today's date.
 */
export const birthdayLimits = (
  year: number,
  month: number,
  today: Date,
): { lastMonth: number; lastDay: number } => {
  const latest = year >= birthYears(today).last;
  const lastMonth = latest ? today.getMonth() : 11;
  const shownMonth = Math.min(month, lastMonth);
  const lastDay =
    latest && shownMonth === today.getMonth() ? today.getDate() : daysInMonth(year, shownMonth);
  return { lastMonth, lastDay };
};

export type BirthdayParts = { day: number; month: number; year: number };

/**
 * The date the wheels show for what was picked. A day or month past the
 * limits shows as the last one allowed, but is kept as picked: going back to a
 * longer month brings the 31st back.
 */
export const shownBirthday = (picked: BirthdayParts, today: Date): BirthdayParts => {
  const { lastMonth } = birthdayLimits(picked.year, picked.month, today);
  const month = Math.min(picked.month, lastMonth);
  const { lastDay } = birthdayLimits(picked.year, month, today);
  return { day: Math.min(picked.day, lastDay), month, year: picked.year };
};

/** Where the wheels start: the saved birthday, or today's day and month some 25 years back. */
export const initialBirthday = (saved: Date | null, today: Date): BirthdayParts =>
  saved
    ? { day: saved.getDate(), month: saved.getMonth(), year: saved.getFullYear() }
    : { day: today.getDate(), month: today.getMonth(), year: today.getFullYear() - 25 };
