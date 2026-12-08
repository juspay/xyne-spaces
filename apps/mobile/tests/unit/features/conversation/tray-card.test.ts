import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  TRAY_DISMISS_DISTANCE,
  TRAY_DISMISS_VELOCITY,
} from '@/src/features/conversation/constants/trays';
import { trayDragCloses } from '@/src/features/conversation/model/floating-card';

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
