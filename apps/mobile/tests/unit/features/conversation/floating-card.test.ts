import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  FLOATING_CARD_NAV_BAR_GAP,
  TRAY_DISMISS_DISTANCE,
  TRAY_DISMISS_VELOCITY,
} from '@/src/features/conversation/constants/trays';
import {
  floatingCardBottom,
  trayDragCloses,
} from '@/src/features/conversation/model/floating-card';

describe('floatingCardBottom', () => {
  it('floats at its gap over a home indicator', () => {
    assert.equal(floatingCardBottom(22, 34, false), 22);
  });

  it('clears a navigation bar that takes taps', () => {
    assert.equal(floatingCardBottom(22, 48, true), 48 + FLOATING_CARD_NAV_BAR_GAP);
  });

  it('keeps its gap above gesture navigation thinner than it', () => {
    assert.equal(floatingCardBottom(22, 0, true), 22);
    assert.equal(floatingCardBottom(26, 16, true), 26);
  });
});

describe('trayDragCloses', () => {
  it('closes past the distance or on a fling down', () => {
    assert.equal(trayDragCloses(TRAY_DISMISS_DISTANCE, 0), true);
    assert.equal(trayDragCloses(10, TRAY_DISMISS_VELOCITY), true);
  });

  it('snaps back from a short, slow drag', () => {
    assert.equal(trayDragCloses(TRAY_DISMISS_DISTANCE - 1, 0), false);
  });

  it('stays open when flung back up, however far it went', () => {
    assert.equal(trayDragCloses(TRAY_DISMISS_DISTANCE * 2, -TRAY_DISMISS_VELOCITY), false);
  });
});
