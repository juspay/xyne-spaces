import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { bodyEndsWithGuardLine } from '@/src/features/conversation/model/body-end-guard';

describe('bodyEndsWithGuardLine', () => {
  it('is false for plain words', () => {
    assert.equal(bodyEndsWithGuardLine('hello'), false);
  });

  it('is true when the body ends in a list item, bulleted or numbered', () => {
    assert.equal(bodyEndsWithGuardLine('- a\n- b'), true);
    assert.equal(bodyEndsWithGuardLine('1. one'), true);
  });

  it('is true when the body ends in a code block', () => {
    assert.equal(bodyEndsWithGuardLine('```\ncode\n```'), true);
  });

  it('is false when words follow the list or code block', () => {
    assert.equal(bodyEndsWithGuardLine('- a\n- b\n\nafter'), false);
    assert.equal(bodyEndsWithGuardLine('text\n\n```js\nx\n```\n\nmore'), false);
  });
});
