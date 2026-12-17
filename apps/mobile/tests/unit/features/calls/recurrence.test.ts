import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  parseRecurrenceRule,
  presetOf,
  presetRecurrence,
  recurrenceProblem,
  recurrenceRule,
  repeatLabel,
  toggleDay,
  type Recurrence,
} from '@/src/features/calls/model/recurrence';

// Thu 17 Dec 2026, the third Thursday.
const START = new Date(2026, 11, 17, 11, 0);
const DAY = new Date(2026, 11, 17);

const preset = (id: Parameters<typeof presetRecurrence>[0]): Recurrence =>
  presetRecurrence(id, START)!;

describe('presets', () => {
  it('make the same rules and labels as the web app', () => {
    assert.equal(recurrenceRule(preset('daily'), START), 'FREQ=DAILY');
    assert.equal(recurrenceRule(preset('weekdays'), START), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    assert.equal(recurrenceRule(preset('monthly'), START), 'FREQ=MONTHLY;BYDAY=3TH');
    assert.equal(repeatLabel(preset('weekdays'), START), 'Every Weekday (Mon – Fri)');
    assert.equal(repeatLabel(preset('monthly'), START), 'Monthly on third Thursday');
    assert.equal(repeatLabel(null, START), 'Does not repeat');
  });

  it("custom opens on weekly, on the start's weekday", () => {
    const custom = preset('custom');
    assert.deepEqual(custom.days, ['TH']);
    assert.equal(repeatLabel(custom, START), 'Weekly on Thursday');
  });

  it('are recognised again, and anything else is custom', () => {
    for (const id of ['daily', 'weekdays', 'monthly'] as const) {
      assert.equal(presetOf(preset(id)), id);
    }
    assert.equal(presetOf(null), 'none');
    assert.equal(presetOf({ ...preset('daily'), interval: 2 }), 'custom');
    assert.equal(presetOf({ ...preset('daily'), ends: 'after' }), 'custom');
  });
});

describe('custom patterns', () => {
  it('carry the interval, the days, the day of the month and a count', () => {
    assert.equal(
      recurrenceRule({ ...preset('custom'), interval: 2, days: ['MO', 'WE'] }, START),
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
    );
    assert.equal(
      recurrenceRule({ ...preset('monthly'), monthlyType: 'monthly_day' }, START),
      'FREQ=MONTHLY;BYMONTHDAY=17',
    );
    const after = { ...preset('daily'), ends: 'after' as const, count: 5 };
    assert.equal(recurrenceRule(after, START), 'FREQ=DAILY;COUNT=5');
    assert.equal(repeatLabel(after, START), 'Daily, ends after 5 occurrences');
  });

  it('keep an end date out of the rule', () => {
    const on = { ...preset('daily'), ends: 'on' as const, endsOn: new Date(2027, 0, 31) };
    assert.equal(recurrenceRule(on, START), 'FREQ=DAILY');
    assert.equal(repeatLabel(on, START), 'Daily, ends on 31 January');
  });

  it('keep picked days in week order', () => {
    assert.deepEqual(toggleDay(['FR'], 'MO'), ['MO', 'FR']);
    assert.deepEqual(toggleDay(['MO', 'FR'], 'MO'), ['FR']);
  });

  it('need a day, and an end on or after the first call', () => {
    assert.equal(
      recurrenceProblem({ ...preset('custom'), days: [] }, DAY),
      'Pick a day to repeat on',
    );
    assert.equal(
      recurrenceProblem({ ...preset('daily'), ends: 'on', endsOn: null }, DAY),
      'Pick when the repeats end',
    );
    assert.equal(
      recurrenceProblem({ ...preset('daily'), ends: 'on', endsOn: new Date(2026, 11, 16) }, DAY),
      'End the repeats after the first call',
    );
    assert.equal(recurrenceProblem({ ...preset('daily'), ends: 'on', endsOn: DAY }, DAY), null);
  });
});

describe('parseRecurrenceRule', () => {
  it('reads back what the form builds', () => {
    for (const recurrence of [
      preset('daily'),
      preset('weekdays'),
      preset('monthly'),
      { ...preset('custom'), interval: 2, days: ['MO', 'WE'] },
      { ...preset('monthly'), monthlyType: 'monthly_day' as const },
      { ...preset('daily'), ends: 'after' as const, count: 5 },
    ]) {
      assert.deepEqual(parseRecurrenceRule(recurrenceRule(recurrence, START)), recurrence);
    }
  });

  it('takes the series end date, or UNTIL, as the last day', () => {
    const endsOn = new Date(2027, 0, 30, 23, 59, 59, 999).getTime();
    const fromSeries = parseRecurrenceRule('FREQ=DAILY', endsOn);
    assert.equal(fromSeries?.ends, 'on');
    assert.equal(fromSeries?.endsOn?.getTime(), new Date(2027, 0, 30).getTime());
    assert.equal(parseRecurrenceRule('RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270130')?.ends, 'on');
    // A count wins over an end date the backend worked out from it.
    assert.equal(parseRecurrenceRule('FREQ=DAILY;COUNT=3', endsOn)?.ends, 'after');
  });

  it('gives up on a frequency the form has no choice for', () => {
    assert.equal(parseRecurrenceRule('FREQ=YEARLY'), null);
    assert.equal(parseRecurrenceRule(''), null);
  });
});
