import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  birthYears,
  birthdayLimits,
  initialBirthday,
  shownBirthday,
} from '@/src/components/user-profile/utils/birthday';
import {
  WHEEL_HEIGHT,
  WHEEL_ROW_HEIGHT,
  landingFor,
  rowCentreY,
  rowVisualAt,
} from '@/src/ui/wheel-picker/geometry';

describe('wheel rows', () => {
  it('puts the picked row in the middle', () => {
    assert.equal(rowCentreY(3, 3 * WHEEL_ROW_HEIGHT), WHEEL_HEIGHT / 2);
  });

  it('shows the middle row whole and rolls the others away', () => {
    const middle = rowVisualAt(WHEEL_HEIGHT / 2);
    assert.equal(middle.scaleY, 1);
    assert.ok(Math.abs(middle.translateY) < 1e-9);
    assert.ok(Math.abs(middle.opacity - 1) < 1e-9);

    const next = rowVisualAt(WHEEL_HEIGHT / 2 + WHEEL_ROW_HEIGHT);
    const outer = rowVisualAt(WHEEL_HEIGHT / 2 + 2 * WHEEL_ROW_HEIGHT);
    assert.ok(next.scaleY < 1 && outer.scaleY < next.scaleY);
    assert.ok(next.opacity < 1 && outer.opacity < next.opacity);
    // Below the middle, rows are drawn up toward it.
    assert.ok(outer.translateY < 0);
  });

  it('is the same either side of the middle', () => {
    const above = rowVisualAt(WHEEL_HEIGHT / 2 - WHEEL_ROW_HEIGHT);
    const below = rowVisualAt(WHEEL_HEIGHT / 2 + WHEEL_ROW_HEIGHT);
    assert.ok(Math.abs(above.scaleY - below.scaleY) < 1e-9);
    assert.ok(Math.abs(above.translateY + below.translateY) < 1e-9);
  });
});

describe('wheel landing', () => {
  it('settles on the nearest row when let go without a fling', () => {
    const landing = landingFor(2.4 * WHEEL_ROW_HEIGHT, 0, 10);
    assert.equal(landing.index, 2);
    assert.equal(landing.fling, false);
  });

  it('carries a fling on in its direction', () => {
    assert.ok(landingFor(5 * WHEEL_ROW_HEIGHT, 2000, 100).index > 5);
    assert.ok(landingFor(50 * WHEEL_ROW_HEIGHT, -2000, 100).index < 50);
  });

  it('never lands past either end', () => {
    assert.equal(landingFor(0, -5000, 30).index, 0);
    assert.equal(landingFor(29 * WHEEL_ROW_HEIGHT, 5000, 30).index, 30);
  });

  it('starts the fling at the finger speed, within bounds', () => {
    const landing = landingFor(0, 1500, 1000);
    assert.ok(landing.duration >= 250 && landing.duration <= 1400);
  });
});

describe('birthday limits', () => {
  const today = new Date(2026, 11, 3);

  it('runs from 100 years back to a year ago', () => {
    assert.deepEqual(birthYears(today), { first: 1926, last: 2025 });
  });

  it('follows the month length and leap years', () => {
    assert.equal(birthdayLimits(2001, 1, today).lastDay, 28);
    assert.equal(birthdayLimits(2000, 1, today).lastDay, 29);
    assert.equal(birthdayLimits(2000, 3, today).lastDay, 30);
  });

  it('stops the latest year at today', () => {
    assert.deepEqual(birthdayLimits(2025, 11, today), { lastMonth: 11, lastDay: 3 });
  });

  it('keeps a picked 31st for when the month allows it', () => {
    const picked = { day: 31, month: 3, year: 2000 };
    assert.equal(shownBirthday(picked, today).day, 30);
    assert.equal(shownBirthday({ ...picked, month: 4 }, today).day, 31);
  });

  it('starts on the saved birthday, or 25 years back', () => {
    assert.deepEqual(initialBirthday(new Date(1994, 6, 9), today), {
      day: 9,
      month: 6,
      year: 1994,
    });
    assert.equal(initialBirthday(null, today).year, 2001);
  });
});
