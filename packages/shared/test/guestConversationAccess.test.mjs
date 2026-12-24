import test from 'node:test';
import assert from 'node:assert/strict';

import { guestConversationChannelAccessWhere } from '../dist/zero/acl/core/guest-acl-utils.js';

function canRead(scopeType, participant, granted) {
  const channel = { scopeType, visibility: 'PUBLIC' };
  return guestConversationChannelAccessWhere({ userID: 'guest' })({
    or: (...terms) => terms.some(Boolean),
    and: (...terms) => terms.every(Boolean),
    cmp: (field, op, value) => op === '!=' ? channel[field] !== value : channel[field] === value,
    exists: relation => relation === 'participants' ? participant : granted,
  });
}

test('guest DM and group DM conversations require participation', () => {
  for (const scope of ['DM', 'GROUP_DM']) {
    assert.equal(canRead(scope, false, true), false);
    assert.equal(canRead(scope, true, false), true);
  }
});

test('guests read regular channel conversations through a grant or participation', () => {
  assert.equal(canRead('DEFAULT', false, true), true);
  assert.equal(canRead('DEFAULT', true, false), true);
  assert.equal(canRead('DEFAULT', false, false), false);
});
