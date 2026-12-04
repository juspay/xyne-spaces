import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  addTag,
  createChannelDraft$,
  isPicked$,
  pressChip,
  removeLastPerson,
  resetCreateChannelDraft,
  togglePerson,
} from '@/src/features/create-channel/state/draft-store';

describe('create-channel draft', () => {
  beforeEach(() => resetCreateChannelDraft());

  it('hands out a new order array on every pick', () => {
    // The header memoises its chips on this array; an array changed in place
    // left new picks off the header until someone was removed.
    const before = createChannelDraft$.order.get();
    togglePerson('a');
    const afterFirst = createChannelDraft$.order.get();
    togglePerson('b');
    assert.notEqual(afterFirst, before);
    assert.notEqual(createChannelDraft$.order.get(), afterFirst);
    assert.deepEqual(createChannelDraft$.order.get(), ['a', 'b']);
  });

  it('hands out a new tags array on every tag', () => {
    const before = createChannelDraft$.tags.get();
    addTag('backend');
    assert.notEqual(createChannelDraft$.tags.get(), before);
  });

  it('picks and puts back', () => {
    togglePerson('a');
    assert.equal(isPicked$('a').get(), true);
    togglePerson('a');
    assert.equal(isPicked$('a').get(), undefined);
    assert.deepEqual(createChannelDraft$.order.get(), []);
  });

  it('removes a chip on the second tap only', () => {
    togglePerson('a');
    togglePerson('b');
    pressChip('a');
    assert.equal(createChannelDraft$.armedId.get(), 'a');
    pressChip('b');
    assert.equal(createChannelDraft$.armedId.get(), 'b');
    pressChip('b');
    assert.deepEqual(createChannelDraft$.order.get(), ['a']);
    assert.equal(createChannelDraft$.armedId.get(), null);
  });

  it('takes the last pick on backspace', () => {
    togglePerson('a');
    togglePerson('b');
    removeLastPerson();
    assert.deepEqual(createChannelDraft$.order.get(), ['a']);
    assert.equal(isPicked$('b').get(), undefined);
  });

  it('ignores a tag twice or empty', () => {
    addTag('x');
    addTag('x');
    addTag('');
    assert.deepEqual(createChannelDraft$.tags.get(), ['x']);
  });
});
