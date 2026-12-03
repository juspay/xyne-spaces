import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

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
