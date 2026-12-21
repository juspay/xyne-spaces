import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  addTag,
  channelPeople,
  createChannelDraft$,
  resetCreateChannelDraft,
} from '@/src/features/create-channel/state/draft-store';

describe('create-channel draft', () => {
  beforeEach(() => resetCreateChannelDraft());

  it('hands out a new tags array on every tag', () => {
    const before = createChannelDraft$.tags.get();
    addTag('backend');
    assert.notEqual(createChannelDraft$.tags.get(), before);
  });

  it('ignores a tag twice or empty', () => {
    addTag('x');
    addTag('x');
    addTag('');
    assert.deepEqual(createChannelDraft$.tags.get(), ['x']);
  });

  it('empties the people with the rest of the draft', () => {
    channelPeople.togglePerson('a');
    createChannelDraft$.name.set('design');
    resetCreateChannelDraft();
    assert.deepEqual(channelPeople.state$.order.get(), []);
    assert.equal(channelPeople.isPersonPicked$('a').get(), undefined);
    assert.equal(createChannelDraft$.name.get(), '');
  });
});
