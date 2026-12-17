import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallStatus } from '@xyne/shared';

import { callTimeLabel, canManageCall, trayInvitees } from '@/src/features/calls/model/call-tray';

// Built when a test runs, not when the file loads: other test files in this
// process set its time zone, and a date must be read in the zone it was made in.
const now = (): Date => new Date(2026, 11, 17, 10, 16);

describe('callTimeLabel', () => {
  it('names the day and the times', () => {
    const start = new Date(2026, 11, 18, 9, 30).getTime();
    assert.equal(callTimeLabel(start, start + 45 * 60_000, now()), 'Tomorrow, 09:30 – 10:15');
    assert.equal(callTimeLabel(start, null, now()), 'Tomorrow, 09:30');
  });
});

describe('canManageCall', () => {
  it('is the organizer, before the call starts', () => {
    const call = { status: CallStatus.SCHEDULED, createdByUserId: 'me' };
    assert.equal(canManageCall(call, 'me'), true);
    assert.equal(canManageCall(call, 'you'), false);
    assert.equal(canManageCall(call, undefined), false);
    assert.equal(canManageCall({ ...call, status: CallStatus.ACTIVE }, 'me'), false);
  });
});

describe('trayInvitees', () => {
  it('puts the organizer first, then teammates, then guests, marking who is in', () => {
    const rows = [
      { userId: 'aria', isExternal: false, joinedAt: 1, leftAt: null },
      { userId: 'g1', isExternal: true, email: 'g@x.com' },
      { userId: 'me', isExternal: false, joinedAt: 1, leftAt: 2 },
      { userId: 'g2', isExternal: true, email: null },
    ];
    assert.deepEqual(trayInvitees(rows, 'me'), [
      { kind: 'person', userId: 'me', organizer: true, inCall: false },
      { kind: 'person', userId: 'aria', organizer: false, inCall: true },
      { kind: 'guest', email: 'g@x.com' },
    ]);
  });
});
