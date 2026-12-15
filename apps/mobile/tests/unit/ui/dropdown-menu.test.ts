import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  GLASS_HANDOFF,
  MENU_BOTTOM_MARGIN,
  MENU_SCREEN_MARGIN,
} from '@/src/ui/dropdown-menu/constants';
import {
  CLOSE_DURATION,
  glassHandedOver,
  menuHeightAt,
  menuWidthAt,
  OPEN_DURATION,
  settleWobbleAt,
} from '@/src/ui/dropdown-menu/motion';
import { placeMenu } from '@/src/ui/dropdown-menu/placement';

const SCREEN = { screenWidth: 400, screenHeight: 800, insetTop: 40, insetBottom: 20 };
const TRIGGER = { x: 348, y: 45, width: 46, height: 46 };

describe('dropdown menu placement', () => {
  it('opens over the trigger from its top right corner and grows down', () => {
    const placement = placeMenu({
      ...SCREEN,
      trigger: TRIGGER,
      width: 220,
      height: 200,
      align: 'end',
    });
    assert.deepEqual(placement.rect, { x: 174, y: 45, width: 220, height: 200 });
    assert.equal(placement.horizontal, 'right');
    assert.equal(placement.vertical, 'top');
  });

  it('lines up with the trigger left edge when aligned to the start', () => {
    const trigger = { ...TRIGGER, x: 6 };
    const placement = placeMenu({ ...SCREEN, trigger, width: 220, height: 200, align: 'start' });
    assert.equal(placement.rect.x, MENU_SCREEN_MARGIN);
    assert.equal(placement.horizontal, 'left');
  });

  it('grows up from the trigger bottom when there is no room below', () => {
    const trigger = { ...TRIGGER, y: 700 };
    const placement = placeMenu({ ...SCREEN, trigger, width: 220, height: 200, align: 'end' });
    assert.equal(placement.vertical, 'bottom');
    assert.equal(placement.rect.y + placement.rect.height, trigger.y + trigger.height);
  });

  it('keeps a menu wider than the room beside its trigger on screen', () => {
    const trigger = { ...TRIGGER, x: 10 };
    const placement = placeMenu({ ...SCREEN, trigger, width: 300, height: 200, align: 'end' });
    assert.equal(placement.rect.x, MENU_SCREEN_MARGIN);
  });

  it('keeps a menu taller than the screen below the top inset', () => {
    const placement = placeMenu({
      ...SCREEN,
      trigger: { ...TRIGGER, y: 300 },
      width: 220,
      height: 900,
      align: 'end',
    });
    assert.equal(placement.rect.y, SCREEN.insetTop + MENU_SCREEN_MARGIN);
  });

  it('may sit flush with a trigger closer to the screen edges than the margins', () => {
    const placement = placeMenu({
      ...SCREEN,
      trigger: TRIGGER,
      width: 220,
      height: 200,
      align: 'end',
    });
    assert.equal(placement.rect.x + placement.rect.width, TRIGGER.x + TRIGGER.width);
    assert.equal(placement.rect.y, TRIGGER.y);
  });

  it('keeps clear of the bottom inset', () => {
    const trigger = { ...TRIGGER, y: 500 };
    const placement = placeMenu({ ...SCREEN, trigger, width: 220, height: 200, align: 'end' });
    assert.equal(placement.vertical, 'top');
    assert.ok(
      placement.rect.y + placement.rect.height <=
        SCREEN.screenHeight - SCREEN.insetBottom - MENU_BOTTOM_MARGIN,
    );
  });
});

describe('dropdown menu motion', () => {
  it('keeps the real trigger until the menu glass has drawn, only when opening from rest', () => {
    assert.equal(glassHandedOver(0, true, 0), false);
    assert.equal(glassHandedOver(GLASS_HANDOFF, true, 0), true);
    // Reopening mid-close, and closing, take over at once: the menu is already drawn.
    assert.equal(glassHandedOver(0, true, 0.4), true);
    assert.equal(glassHandedOver(0, false, 1), true);
  });

  it('opens from the trigger and settles on the menu', () => {
    assert.equal(menuWidthAt(0, true, 0), 0);
    assert.equal(menuHeightAt(0, true, 0), 0);
    assert.equal(menuWidthAt(OPEN_DURATION, true, 0), 1);
    assert.equal(menuHeightAt(OPEN_DURATION, true, 0), 1);
  });

  it('lets the width lead the height', () => {
    assert.ok(menuWidthAt(0.05, true, 0) > menuHeightAt(0.05, true, 0));
    // The height waits 20ms before it moves at all.
    assert.equal(menuHeightAt(0.02, true, 0), 0);
  });

  it('overshoots a little on the way in', () => {
    let widthPeak = 0;
    let heightPeak = 0;
    for (let t = 0; t < OPEN_DURATION; t += 0.002) {
      widthPeak = Math.max(widthPeak, menuWidthAt(t, true, 0));
      heightPeak = Math.max(heightPeak, menuHeightAt(t, true, 0));
    }
    assert.ok(widthPeak > 1.01 && widthPeak < 1.03, `width peak ${widthPeak}`);
    assert.ok(heightPeak > 1.005 && heightPeak < 1.025, `height peak ${heightPeak}`);
  });

  it('carries on from where an interrupted morph was', () => {
    assert.equal(menuWidthAt(0, true, 0.4), 0.4);
    assert.equal(menuWidthAt(0, false, 0.6), 0.6);
  });

  it('pours back into the trigger, the width first', () => {
    assert.ok(menuWidthAt(0.1, false, 1) < menuHeightAt(0.1, false, 1));
    assert.equal(menuWidthAt(0.17, false, 1), 0);
    assert.equal(menuHeightAt(0.2, false, 1), 0);
  });

  it('settles the trigger with a wobble that dies out', () => {
    assert.equal(settleWobbleAt(0.1, false, 1), 0);
    assert.notEqual(settleWobbleAt(0.25, false, 1), 0);
    assert.equal(settleWobbleAt(CLOSE_DURATION, false, 1), 0);
    assert.equal(settleWobbleAt(0.25, true, 1), 0);
  });
});
