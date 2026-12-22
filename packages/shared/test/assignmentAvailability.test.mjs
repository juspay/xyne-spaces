import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ASSIGNMENT_OFFLINE_UNTIL,
  getAssignmentAvailability,
  isAssignmentOfflineUntil,
} from '../dist/utils/assignmentAvailability.js';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);

test('no end time or one in the past is online', () => {
  assert.equal(getAssignmentAvailability(null, NOW), 'ONLINE');
  assert.equal(getAssignmentAvailability(undefined, NOW), 'ONLINE');
  assert.equal(getAssignmentAvailability(NOW - 1, NOW), 'ONLINE');
});

test('a real end time in the future is a break', () => {
  assert.equal(getAssignmentAvailability(NOW + 30 * 60 * 1000, NOW), 'BREAK');
  assert.equal(getAssignmentAvailability(Date.UTC(2030, 11, 31), NOW), 'BREAK');
});

test('the offline date is offline, never a break', () => {
  assert.equal(getAssignmentAvailability(ASSIGNMENT_OFFLINE_UNTIL, NOW), 'OFFLINE');
  assert.equal(isAssignmentOfflineUntil(ASSIGNMENT_OFFLINE_UNTIL), true);
  assert.equal(isAssignmentOfflineUntil(ASSIGNMENT_OFFLINE_UNTIL - 1000), false);
  assert.equal(isAssignmentOfflineUntil(null), false);
});
