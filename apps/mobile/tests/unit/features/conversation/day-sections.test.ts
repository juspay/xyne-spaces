import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { threadDayWords } from '@/src/features/conversation/model/day-sections';

// Local wall-clock times, so the days hold in any time zone. Monday, Dec 21 2026.
const at = (month: number, day: number, hour: number, minute = 0, year = 2026): number =>
  new Date(year, month - 1, day, hour, minute).getTime();
const NOW = at(12, 21, 10);

describe('threadDayWords', () => {
  it('leaves today to the time alone', () => {
    assert.equal(threadDayWords(at(12, 21, 0, 3), NOW), undefined);
  });

  it('says yesterday, even just before midnight', () => {
    assert.equal(threadDayWords(at(12, 20, 23, 58), NOW), 'Yesterday');
  });

  it('names the weekday within the week', () => {
    assert.equal(threadDayWords(at(12, 16, 18, 45), NOW), 'Wednesday');
    assert.equal(threadDayWords(at(12, 15, 9), NOW), 'Tuesday');
  });

  it('gives the date from a week back', () => {
    assert.equal(threadDayWords(at(12, 14, 9), NOW), 'Dec 14');
    assert.equal(threadDayWords(at(3, 2, 9), NOW), 'Mar 2');
  });

  it('adds the year for an earlier year', () => {
    assert.equal(threadDayWords(at(12, 28, 16, 15, 2025), NOW), 'Dec 28, 2025');
  });
});
