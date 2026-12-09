import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  claimHoldHaptic,
  clearHoldSource,
  getHoldSource,
  setHoldSource,
} from '@/src/features/conversation/model/hold-source-store';

const source = { content: {} as never, measure: (): void => undefined };

describe('hold source store', () => {
  beforeEach(() => clearHoldSource());

  it('serves the latest registered row by message id', () => {
    setHoldSource('a', source);
    assert.ok(getHoldSource('a'));
    assert.equal(getHoldSource('b'), undefined);
    setHoldSource('b', source);
    assert.equal(getHoldSource('a'), undefined);
    clearHoldSource();
    assert.equal(getHoldSource('b'), undefined);
    assert.equal(getHoldSource(undefined), undefined);
  });
});

describe('claimHoldHaptic', () => {
  beforeEach(() => clearHoldSource());

  it('plays once per hold, so a remount of the same hold stays quiet', () => {
    setHoldSource('a', source);
    assert.equal(claimHoldHaptic('a'), true);
    assert.equal(claimHoldHaptic('a'), false);
  });

  it('plays again for a new hold or once the hold is cleared', () => {
    setHoldSource('a', source);
    claimHoldHaptic('a');
    setHoldSource('a', source);
    assert.equal(claimHoldHaptic('a'), true);
    clearHoldSource();
    assert.equal(claimHoldHaptic('a'), true);
  });

  it('plays for a different message', () => {
    claimHoldHaptic('a');
    assert.equal(claimHoldHaptic('b'), true);
  });
});
