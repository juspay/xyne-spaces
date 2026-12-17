/**
 * How a scheduled call repeats, and the RRULE the backend takes for it.
 *
 * `buildRecurrenceRule`, `getRecurrenceLabel` and `getWeekdayOccurrence` are
 * the web app's (dashboard `ScheduleCallModal/recurrence.ts` and `dateTime.ts`),
 * copied as they are so both apps make the same series. Below them, the
 * mobile form's own shape and its presets.
 */

export type RecurrenceFrequency = 'DAY' | 'WEEK' | 'MONTH';
export type MonthlyType = 'monthly_day' | 'monthly_nth_weekday';
export type SeriesEndsType = 'never' | 'on' | 'after';

export const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth'];

export const DAY_OPTIONS: { key: string; label: string }[] = [
  { key: 'SU', label: 'S' },
  { key: 'MO', label: 'M' },
  { key: 'TU', label: 'T' },
  { key: 'WE', label: 'W' },
  { key: 'TH', label: 'T' },
  { key: 'FR', label: 'F' },
  { key: 'SA', label: 'S' },
];

export const DAY_KEYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

const RRULE_FREQ: Record<RecurrenceFrequency, string> = {
  DAY: 'DAILY',
  WEEK: 'WEEKLY',
  MONTH: 'MONTHLY',
};

const FULL_DAY_NAME: Record<string, string> = {
  SU: 'Sunday',
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
};

const SHORT_DAY_NAME: Record<string, string> = {
  SU: 'Sun',
  MO: 'Mon',
  TU: 'Tue',
  WE: 'Wed',
  TH: 'Thu',
  FR: 'Fri',
  SA: 'Sat',
};

const isValidDate = (date: unknown): date is Date =>
  date instanceof Date && !Number.isNaN(date.getTime());

export const getWeekdayOccurrence = (
  date: Date,
): { occurrence: number; weekday: string; isLast: boolean; ordinalWord: string } => {
  if (!isValidDate(date)) {
    return { occurrence: 1, weekday: 'Monday', isLast: false, ordinalWord: 'first' };
  }

  const year = date.getFullYear();
  const month = date.getMonth();
  const dayOfMonth = date.getDate();
  const targetWeekday = date.getDay();

  let occurrence = 0;
  for (let d = 1; d <= dayOfMonth; d++) {
    const tempDate = new Date(year, month, d);
    if (tempDate.getDay() === targetWeekday) {
      occurrence++;
    }
  }

  const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
  let isLast = true;
  for (let d = dayOfMonth + 1; d <= lastDayOfMonth; d++) {
    const tempDate = new Date(year, month, d);
    if (tempDate.getDay() === targetWeekday) {
      isLast = false;
      break;
    }
  }

  const WEEKDAY_NAMES = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ];

  return {
    occurrence,
    weekday: WEEKDAY_NAMES[targetWeekday] ?? 'Monday',
    isLast,
    ordinalWord: ORDINAL_WORDS[occurrence - 1] || `${occurrence}th`,
  };
};

interface BuildRecurrenceRuleParams {
  recurrenceFrequency: RecurrenceFrequency;
  repeatValue: number | '';
  recurrenceDays: string[];
  monthlyType: MonthlyType;
  startsAt: Date;
  seriesEndsType: SeriesEndsType;
  occurrenceCount: number | '';
}

export function buildRecurrenceRule({
  recurrenceFrequency,
  repeatValue,
  recurrenceDays,
  monthlyType,
  startsAt,
  seriesEndsType,
  occurrenceCount,
}: BuildRecurrenceRuleParams): string {
  let rule = `FREQ=${RRULE_FREQ[recurrenceFrequency]}`;

  if (typeof repeatValue === 'number' && repeatValue > 1) {
    rule += `;INTERVAL=${repeatValue}`;
  }

  if (recurrenceFrequency === 'WEEK' && recurrenceDays.length > 0) {
    rule += `;BYDAY=${recurrenceDays.join(',')}`;
  }

  if (recurrenceFrequency === 'MONTH') {
    if (monthlyType === 'monthly_day') {
      rule += `;BYMONTHDAY=${startsAt.getDate()}`;
    } else if (monthlyType === 'monthly_nth_weekday') {
      const { occurrence, weekday } = getWeekdayOccurrence(startsAt);
      const weekdayCode = weekday.substring(0, 2).toUpperCase();
      rule += `;BYDAY=${occurrence}${weekdayCode}`;
    }
  }

  if (seriesEndsType === 'after') {
    rule += `;COUNT=${occurrenceCount}`;
  }

  return rule;
}

interface GetRecurrenceLabelParams {
  isRecurring: boolean;
  recurrenceFrequency: RecurrenceFrequency;
  repeatValue: number | '';
  recurrenceDays: string[];
  monthlyType: MonthlyType;
  startsAt: Date;
  seriesEndsType: SeriesEndsType;
  seriesEndsOn: Date | null;
  occurrenceCount: number | '';
}

export function getRecurrenceLabel({
  isRecurring,
  recurrenceFrequency,
  repeatValue,
  recurrenceDays,
  monthlyType,
  startsAt,
  seriesEndsType,
  seriesEndsOn,
  occurrenceCount,
}: GetRecurrenceLabelParams): string {
  if (!isRecurring) return 'Does not repeat';

  let baseLabel = '';

  if (recurrenceFrequency === 'DAY') {
    baseLabel = repeatValue === 1 ? 'Daily' : `Every ${repeatValue} days`;
  } else if (recurrenceFrequency === 'WEEK') {
    const weekdaySet = new Set(['MO', 'TU', 'WE', 'TH', 'FR']);
    const hasWeekdays = recurrenceDays.length === 5 && recurrenceDays.every(d => weekdaySet.has(d));

    if (hasWeekdays && repeatValue === 1) {
      baseLabel = 'Every Weekday (Mon – Fri)';
    } else if (recurrenceDays.length === 1 && repeatValue === 1) {
      const dayKey = recurrenceDays[0];
      baseLabel = dayKey
        ? `Weekly on ${FULL_DAY_NAME[dayKey] ?? 'selected day'}`
        : 'Weekly on selected day';
    } else if (recurrenceDays.length > 0 && repeatValue === 1) {
      const dayNames = recurrenceDays.map(d => SHORT_DAY_NAME[d] || d);
      baseLabel =
        dayNames.length <= 3
          ? `Weekly on ${dayNames.join(', ')}`
          : `Weekly on ${dayNames.length} days`;
    } else if (repeatValue === 1) {
      baseLabel = 'Weekly';
    } else {
      baseLabel = `Every ${repeatValue} weeks`;
    }
  } else if (recurrenceFrequency === 'MONTH') {
    if (monthlyType === 'monthly_day') {
      const dayOfMonth = startsAt.getDate();
      baseLabel =
        repeatValue === 1
          ? `Monthly on day ${dayOfMonth}`
          : `Every ${repeatValue} months on day ${dayOfMonth}`;
    } else {
      const { occurrence, weekday } = getWeekdayOccurrence(startsAt);
      const ordinalWord = ORDINAL_WORDS[occurrence - 1] || `${occurrence}th`;
      baseLabel =
        repeatValue === 1
          ? `Monthly on ${ordinalWord} ${weekday}`
          : `Every ${repeatValue} months on ${ordinalWord} ${weekday}`;
    }
  } else {
    baseLabel = 'Custom';
  }

  if (seriesEndsType === 'on' && seriesEndsOn) {
    const day = seriesEndsOn.getDate();
    const month = seriesEndsOn.toLocaleString('en-US', { month: 'long' });
    return `${baseLabel}, ends on ${day} ${month}`;
  }

  if (seriesEndsType === 'after' && occurrenceCount) {
    return `${baseLabel}, ends after ${occurrenceCount} ${occurrenceCount === 1 ? 'occurrence' : 'occurrences'}`;
  }

  return baseLabel;
}

// ── The mobile form ─────────────────────────────────────────────────────────

/** A repeating call's pattern. The form holds null for a call that happens once. */
export type Recurrence = {
  frequency: RecurrenceFrequency;
  /** Every N days, weeks or months; at least 1. */
  interval: number;
  /** For WEEK: the days, as `DAY_KEYS`, in week order. */
  days: readonly string[];
  /** For MONTH: on the start's day of the month, or on its nth weekday. */
  monthlyType: MonthlyType;
  ends: SeriesEndsType;
  /** For `on`: midnight of the last day, local time. */
  endsOn: Date | null;
  /** For `after`: how many calls in all. */
  count: number;
};

/** The Repeat screen's choices, as the web app's menu offers them. */
export type RepeatPreset = 'none' | 'daily' | 'weekdays' | 'monthly' | 'custom';

/** The web app's default for "after N occurrences". */
export const DEFAULT_OCCURRENCES = 13;
export const MAX_OCCURRENCES = 365;
export const MAX_INTERVAL = 99;

const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR'];

const base = (patch: Partial<Recurrence>): Recurrence => ({
  frequency: 'WEEK',
  interval: 1,
  days: [],
  monthlyType: 'monthly_day',
  ends: 'never',
  endsOn: null,
  count: DEFAULT_OCCURRENCES,
  ...patch,
});

/** The start's weekday, as a `DAY_KEYS` code. */
export function weekdayKey(start: Date): string {
  return DAY_KEYS[start.getDay()] ?? 'MO';
}

/** A preset's pattern; null for `none`. `custom` opens on weekly, on the start's weekday. */
export function presetRecurrence(preset: RepeatPreset, start: Date): Recurrence | null {
  switch (preset) {
    case 'none':
      return null;
    case 'daily':
      return base({ frequency: 'DAY' });
    case 'weekdays':
      return base({ frequency: 'WEEK', days: WEEKDAYS });
    case 'monthly':
      return base({ frequency: 'MONTH', monthlyType: 'monthly_nth_weekday' });
    case 'custom':
      return base({ frequency: 'WEEK', days: [weekdayKey(start)] });
  }
}

/** Which preset a pattern is, so the Repeat screen can tick it. */
export function presetOf(recurrence: Recurrence | null): RepeatPreset {
  if (!recurrence) return 'none';
  const { frequency, interval, days, monthlyType, ends } = recurrence;
  if (interval !== 1 || ends !== 'never') return 'custom';
  if (frequency === 'DAY') return 'daily';
  if (frequency === 'WEEK' && sameDays(days, WEEKDAYS)) return 'weekdays';
  if (frequency === 'MONTH' && monthlyType === 'monthly_nth_weekday') return 'monthly';
  return 'custom';
}

/** "Daily", "Monthly on third Thursday, ends after 13 occurrences", "Does not repeat". */
export function repeatLabel(recurrence: Recurrence | null, start: Date): string {
  return getRecurrenceLabel({
    isRecurring: recurrence !== null,
    recurrenceFrequency: recurrence?.frequency ?? 'WEEK',
    repeatValue: recurrence?.interval ?? 1,
    recurrenceDays: [...(recurrence?.days ?? [])],
    monthlyType: recurrence?.monthlyType ?? 'monthly_day',
    startsAt: start,
    seriesEndsType: recurrence?.ends ?? 'never',
    seriesEndsOn: recurrence?.endsOn ?? null,
    occurrenceCount: recurrence?.count ?? '',
  });
}

/** The RRULE for a pattern starting at `start`. An end date goes as `endsOn`, not in here. */
export function recurrenceRule(recurrence: Recurrence, start: Date): string {
  return buildRecurrenceRule({
    recurrenceFrequency: recurrence.frequency,
    repeatValue: recurrence.interval,
    recurrenceDays: [...recurrence.days],
    monthlyType: recurrence.monthlyType,
    startsAt: start,
    seriesEndsType: recurrence.ends,
    occurrenceCount: recurrence.count,
  });
}

/** Adds or takes away a weekday, keeping the week's order. */
export function toggleDay(days: readonly string[], key: string): string[] {
  const next = days.includes(key) ? days.filter(day => day !== key) : [...days, key];
  return DAY_KEYS.filter(day => next.includes(day));
}

/**
 * The last moment the series may have a call in: the end of its end day. The
 * backend drops any call after `endsOn`, so midnight would lose that day's.
 */
export function seriesEndsAt(endsOn: Date): number {
  const end = new Date(endsOn);
  end.setHours(23, 59, 59, 999);
  return end.getTime();
}

/** What stops a pattern from being sent; null once it can go. */
export function recurrenceProblem(recurrence: Recurrence, startDay: Date): string | null {
  if (recurrence.frequency === 'WEEK' && recurrence.days.length === 0) {
    return 'Pick a day to repeat on';
  }
  if (recurrence.ends === 'on') {
    if (!recurrence.endsOn) return 'Pick when the repeats end';
    if (recurrence.endsOn.getTime() < startDay.getTime()) {
      return 'End the repeats after the first call';
    }
  }
  return null;
}

/**
 * Reads a saved series back into the form's pattern, as the web app's
 * `applyRRule` does: FREQ, INTERVAL, BYDAY (a numbered weekday means the nth
 * weekday of the month), BYMONTHDAY and COUNT. Without COUNT, the series'
 * `endsOn`, or else the rule's UNTIL, is its end date. Null if the rule has
 * no frequency the form knows.
 */
export function parseRecurrenceRule(rule: string, endsOn?: number | null): Recurrence | null {
  const parts = new Map(
    rule
      .replace(/^RRULE:/i, '')
      .split(';')
      .map(part => part.split('=') as [string, string | undefined])
      .filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1]))
      .map(([key, value]) => [key.toUpperCase(), value.toUpperCase()]),
  );
  const frequency = FREQUENCY_OF[parts.get('FREQ') ?? ''];
  if (!frequency) return null;

  const interval = Math.max(1, Number(parts.get('INTERVAL') ?? 1) || 1);
  const byDay = (parts.get('BYDAY') ?? '').split(',').filter(Boolean);
  const count = Number(parts.get('COUNT') ?? 0);
  const until = parseUntil(parts.get('UNTIL'));
  const end = endsOn ? new Date(endsOn) : until;

  return base({
    frequency,
    interval,
    days: frequency === 'WEEK' ? DAY_KEYS.filter(day => byDay.includes(day)) : [],
    monthlyType:
      frequency === 'MONTH' && byDay.some(day => /^-?\d/.test(day))
        ? 'monthly_nth_weekday'
        : 'monthly_day',
    ...(count > 0
      ? { ends: 'after' as const, count }
      : end
        ? { ends: 'on' as const, endsOn: startOfLocalDay(end) }
        : {}),
  });
}

const FREQUENCY_OF: Record<string, RecurrenceFrequency> = {
  DAILY: 'DAY',
  WEEKLY: 'WEEK',
  MONTHLY: 'MONTH',
};

/** UNTIL=20270130 or 20270130T235959Z. */
function parseUntil(value: string | undefined): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value ?? '');
  if (!match) return null;
  const [, y, mo, d, h = '0', mi = '0', se = '0', utc] = match;
  return utc
    ? new Date(Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +se))
    : new Date(+y!, +mo! - 1, +d!, +h, +mi, +se);
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function sameDays(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(day => b.includes(day));
}
