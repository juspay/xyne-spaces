jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { isScheduleDue } from './cronUtils';

const window = { earlyMs: 60_000, lateMs: 60 * 60_000 };
const at = (iso: string) => new Date(iso);

describe('isScheduleDue', () => {
  // 2026-12-22 is a Tuesday (weekday 2).
  const weekdays = { scheduledTime: '09:30', daysOfWeek: '1,2,3,4,5' };

  it('accepts a run at the scheduled time and for the hour after it', () => {
    expect(isScheduleDue(weekdays, at('2026-12-22T09:30:00Z'), window)).toBe(true);
    expect(isScheduleDue(weekdays, at('2026-12-22T10:29:00Z'), window)).toBe(true);
  });

  it('accepts a run up to a minute early', () => {
    expect(isScheduleDue(weekdays, at('2026-12-22T09:29:30Z'), window)).toBe(true);
  });

  it('rejects a run away from the scheduled time', () => {
    expect(isScheduleDue(weekdays, at('2026-12-22T08:00:00Z'), window)).toBe(false);
    expect(isScheduleDue(weekdays, at('2026-12-22T11:00:00Z'), window)).toBe(false);
  });

  it('rejects a run on a day the schedule does not include', () => {
    expect(isScheduleDue(weekdays, at('2026-12-26T09:30:00Z'), window)).toBe(false); // Saturday
  });

  it('follows a late run across midnight', () => {
    const lateEvening = { scheduledTime: '23:45', daysOfWeek: '2' };
    expect(isScheduleDue(lateEvening, at('2026-12-23T00:15:00Z'), window)).toBe(true);
    expect(isScheduleDue(lateEvening, at('2026-12-24T00:15:00Z'), window)).toBe(false);
  });

  it('matches a day of the month, and the last day', () => {
    const monthly = { scheduledTime: '06:00', daysOfWeek: '-', monthlyMode: 'DAY_OF_MONTH' as const };
    expect(isScheduleDue({ ...monthly, monthlyValue: 22 }, at('2026-12-22T06:10:00Z'), window)).toBe(true);
    expect(isScheduleDue({ ...monthly, monthlyValue: 21 }, at('2026-12-22T06:10:00Z'), window)).toBe(false);
    expect(isScheduleDue({ ...monthly, monthlyValue: -1 }, at('2026-12-31T06:10:00Z'), window)).toBe(true);
    expect(isScheduleDue({ ...monthly, monthlyValue: -1 }, at('2026-12-30T06:10:00Z'), window)).toBe(false);
  });

  it('matches the nth and the last weekday of the month', () => {
    const monthly = { scheduledTime: '06:00', daysOfWeek: '-', monthlyMode: 'NTH_WEEKDAY' as const };
    // 2026-12-22 is the fourth Tuesday of December; 2026-12-29 is the last.
    expect(isScheduleDue({ ...monthly, monthlyValue: 42 }, at('2026-12-22T06:00:00Z'), window)).toBe(true);
    expect(isScheduleDue({ ...monthly, monthlyValue: 32 }, at('2026-12-22T06:00:00Z'), window)).toBe(false);
    expect(isScheduleDue({ ...monthly, monthlyValue: 52 }, at('2026-12-29T06:00:00Z'), window)).toBe(true);
    expect(isScheduleDue({ ...monthly, monthlyValue: 52 }, at('2026-12-22T06:00:00Z'), window)).toBe(false);
  });
});
