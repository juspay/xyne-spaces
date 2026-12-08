import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createPeopleSelection } from '@/src/features/people-picker/state/people-selection';

describe('people selection', () => {
  const selection = createPeopleSelection();
  const order$ = selection.state$.order;
  const armedChip$ = selection.state$.armedChipId;

  beforeEach(() => selection.reset());

  it('hands out a new order array on every pick', () => {
    // The header memoises its chips on this array; an array changed in place
    // left new picks off the header until someone was removed.
    const before = order$.get();
    selection.togglePerson('a');
    const afterFirst = order$.get();
    selection.togglePerson('b');
    assert.notEqual(afterFirst, before);
    assert.notEqual(order$.get(), afterFirst);
    assert.deepEqual(order$.get(), ['a', 'b']);
  });

  it('picks and puts back', () => {
    assert.equal(selection.togglePerson('a'), 'picked');
    assert.equal(selection.isPersonPicked$('a').get(), true);
    assert.equal(selection.togglePerson('a'), 'removed');
    assert.equal(selection.isPersonPicked$('a').get(), undefined);
    assert.deepEqual(order$.get(), []);
  });

  it('removes a chip on the second tap only', () => {
    selection.togglePerson('a');
    selection.togglePerson('b');
    selection.tapPersonChip('a');
    assert.equal(armedChip$.get(), 'a');
    selection.tapPersonChip('b');
    assert.equal(armedChip$.get(), 'b');
    selection.tapPersonChip('b');
    assert.deepEqual(order$.get(), ['a']);
    assert.equal(armedChip$.get(), null);
  });

  it('takes the last pick on backspace', () => {
    selection.togglePerson('a');
    selection.togglePerson('b');
    selection.removeLastPerson();
    assert.deepEqual(order$.get(), ['a']);
    assert.equal(selection.isPersonPicked$('b').get(), undefined);
  });

  it('refuses a pick past its limit, but still puts people back', () => {
    const small = createPeopleSelection({ max: 2 });
    small.togglePerson('a');
    small.togglePerson('b');
    assert.equal(small.togglePerson('c'), 'full');
    assert.deepEqual(small.state$.order.get(), ['a', 'b']);
    assert.equal(small.isPersonPicked$('c').get(), undefined);
    assert.equal(small.togglePerson('a'), 'removed');
    assert.equal(small.togglePerson('c'), 'picked');
  });

  it('keeps separate flows apart', () => {
    const other = createPeopleSelection();
    selection.togglePerson('a');
    assert.deepEqual(other.state$.order.get(), []);
  });
});
