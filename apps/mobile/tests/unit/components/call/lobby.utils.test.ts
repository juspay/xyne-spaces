import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InvitationResponse } from '@xyne/shared';

import {
  canAdmit,
  lobbyRequests,
  guestCount,
  waitingNames,
} from '@/src/components/call/LobbyRequests/lobby.utils';

const row = (id: string, response: string, invitedAt: number, extra = {}) => ({
  id,
  userId: `u-${id}`,
  response,
  invitedAt,
  ...extra,
});

describe('lobbyRequests', () => {
  it('lists who is asking to join, oldest first, with their names', () => {
    const rows = [
      row('a', InvitationResponse.ACCEPTED, 1),
      row('b', InvitationResponse.REQUESTED, 30, { displayName: ' Mei ', isExternal: true }),
      row('c', InvitationResponse.REQUESTED, 20),
      row('d', InvitationResponse.REQUESTED, 40),
      row('e', InvitationResponse.DECLINED, 5),
    ];
    const names: Record<string, string> = { 'u-c': 'Aria Khan' };
    assert.deepEqual(
      lobbyRequests(rows, id => names[id]),
      [
        { participantId: 'c', userId: 'u-c', name: 'Aria Khan', isGuest: false },
        { participantId: 'b', userId: 'u-b', name: 'Mei', isGuest: true },
        { participantId: 'd', userId: 'u-d', name: 'Guest', isGuest: false },
      ],
    );
  });
});

describe('canAdmit', () => {
  const rows = [
    row('me', InvitationResponse.ACCEPTED, 1, { userId: 'me' }),
    row('x', InvitationResponse.INVITED, 1, { userId: 'invited' }),
  ];

  it('lets the host and anyone in the call admit, and no one else', () => {
    assert.equal(canAdmit(rows, 'me', false), true);
    assert.equal(canAdmit(rows, 'invited', false), false);
    assert.equal(canAdmit(rows, 'invited', true), true);
  });
});

describe('several people waiting', () => {
  const person = (name: string, isGuest = false) => ({
    participantId: `p-${name}`,
    userId: `u-${name}`,
    name,
    isGuest,
  });

  it('marks a named guest, as the single card does', () => {
    assert.equal(waitingNames([person('Mei'), person('Aria', true)]), 'Mei and Aria (guest)');
  });

  it('counts the guests among those not named', () => {
    assert.equal(
      waitingNames([person('Mei'), person('Aria'), person('Raj', true), person('Ola', true)]),
      'Mei, Aria and 2 more (2 guests)',
    );
    assert.equal(
      waitingNames([person('Mei', true), person('Aria'), person('Raj')]),
      'Mei (guest), Aria and 1 more',
    );
  });

  it('reads the number of guests in the spoken summary', () => {
    assert.equal(guestCount([person('Mei'), person('Aria', true)]), ', 1 guest');
    assert.equal(guestCount([person('Mei', true), person('Aria', true)]), ', 2 guests');
    assert.equal(guestCount([person('Mei'), person('Aria')]), '');
  });
});
