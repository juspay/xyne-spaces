import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  getBubblesReturning,
  setBubblesReturning,
  subscribeBubblesReturning,
} from '@/src/features/conversation/model/bubble-return-store';

describe('bubble return store', () => {
  afterEach(() => setBubblesReturning(false));

  it('starts not returning and reads back what was set', () => {
    assert.equal(getBubblesReturning(), false);
    setBubblesReturning(true);
    assert.equal(getBubblesReturning(), true);
  });

  it('tells subscribers only of real changes, until they unsubscribe', () => {
    let calls = 0;
    const unsubscribe = subscribeBubblesReturning(() => {
      calls += 1;
    });
    setBubblesReturning(true);
    setBubblesReturning(true);
    assert.equal(calls, 1);
    unsubscribe();
    setBubblesReturning(false);
    assert.equal(calls, 1);
  });
});
