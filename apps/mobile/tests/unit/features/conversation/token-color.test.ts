import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { colorOf } from '@/src/features/conversation/model/token-color';

describe('colorOf', () => {
  it('passes a resolved colour through', () => {
    assert.equal(colorOf('#112233'), '#112233');
  });

  it('falls back to the icon’s own colour until the theme resolves', () => {
    assert.equal(colorOf(undefined), 'currentColor');
    assert.equal(colorOf(0), 'currentColor');
  });
});
