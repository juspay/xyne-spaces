import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallStatus } from '@xyne/shared';

import {
  callCardHeight,
  callCardLine,
  callCardModel,
  callCardState,
  callElapsedLabel,
  callFaceStack,
  callLengthLabel,
  callPeopleIds,
  callPeopleLabel,
  callTimesLabel,
  callTitleOf,
  hasJoinedCall,
  isCallActive,
  isInCallNow,
  isRoomInCall,
  parseCallMetadata,
  selfJoinedCall,
} from '@/src/features/conversation/model/call-card';

const at = (hours: number, minutes: number): number =>
  new Date(2026, 9, 15, hours, minutes).getTime();

describe('parseCallMetadata', () => {
  it('reads a call message and nothing else', () => {
    assert.deepEqual(parseCallMetadata('{"isCallMessage":true,"callId":"c1"}'), {
      isCallMessage: true,
      callId: 'c1',
    });
    assert.equal(parseCallMetadata('{"messageSubtype":"user_not_in_channel"}'), null);
    assert.equal(parseCallMetadata('not json'), null);
    assert.equal(parseCallMetadata(null), null);
  });
});

describe('callLengthLabel', () => {
  it('writes seconds, minutes and hours', () => {
    assert.equal(callLengthLabel(40_000), '40 sec');
    assert.equal(callLengthLabel(200), '1 sec');
    assert.equal(callLengthLabel(14 * 60_000 + 30_000), '14 min');
    assert.equal(callLengthLabel(65 * 60_000), '1 hr 5 min');
    assert.equal(callLengthLabel(120 * 60_000), '2 hr');
  });
});

describe('callTimesLabel', () => {
  it('says the meridiem once when both ends share it', () => {
    assert.equal(callTimesLabel(at(11, 20), 14 * 60_000), '11:20–11:34 am');
  });

  it('says both across noon, and only the start without a length', () => {
    assert.equal(callTimesLabel(at(11, 50), 20 * 60_000), '11:50 am–12:10 pm');
    assert.equal(callTimesLabel(at(11, 20), null), '11:20 am');
  });
});

describe('callCardModel', () => {
  it('reads a call still going as active, with when it started', () => {
    assert.deepEqual(
      callCardModel({ isCallMessage: true, callId: 'ext-1', operation: 'call_active' }, at(11, 20)),
      {
        callId: 'ext-1',
        title: null,
        isActive: true,
        startedLabel: 'Started 11:20 am',
        lengthLabel: null,
        timesLabel: '11:20 am',
      },
    );
  });

  it('reads any other stage as ended, with its length and times', () => {
    assert.deepEqual(
      callCardModel(
        { isCallMessage: true, callTitle: ' Retry fix huddle ', durationMs: 14 * 60_000 },
        at(11, 20),
      ),
      {
        callId: null,
        title: 'Retry fix huddle',
        isActive: false,
        startedLabel: 'Started 11:20 am',
        lengthLabel: '14 min',
        timesLabel: '11:20–11:34 am',
      },
    );
  });

  it('leaves the length out when the message has none', () => {
    const model = callCardModel({ isCallMessage: true, operation: 'call_ended' }, at(9, 5));
    assert.equal(model.lengthLabel, null);
    assert.equal(model.timesLabel, '9:05 am');
  });
});

describe('callTitleOf', () => {
  it('prefers the message\'s title, then the call\'s, then "Call"', () => {
    assert.equal(callTitleOf('Standup', 'Other'), 'Standup');
    assert.equal(callTitleOf(null, ' Design review '), 'Design review');
    assert.equal(callTitleOf(null, '  '), 'Call');
    assert.equal(callTitleOf(null, undefined), 'Call');
  });
});

describe('who was in the call', () => {
  const rows = [
    { userId: 'joined-left', joinedAt: 10, leftAt: 20 },
    { userId: 'rejoined', joinedAt: 30, leftAt: 20 },
    { userId: 'in', joinedAt: 10, leftAt: null },
    { userId: 'invited', joinedAt: null },
  ];

  it('counts anyone with a join as joined, and only those not left since as in it now', () => {
    assert.deepEqual(
      rows.filter(hasJoinedCall).map(row => row.userId),
      ['joined-left', 'rejoined', 'in'],
    );
    assert.deepEqual(
      rows.filter(isInCallNow).map(row => row.userId),
      ['rejoined', 'in'],
    );
  });

  it('shows those in a live call now, and everyone who joined an ended one', () => {
    assert.deepEqual(callPeopleIds(rows, true), ['rejoined', 'in']);
    assert.deepEqual(callPeopleIds(rows, false), ['joined-left', 'rejoined', 'in']);
  });

  it('knows whether you joined from your own row, and nothing until the call loads', () => {
    assert.equal(selfJoinedCall([{ userId: 'me', joinedAt: 10, leftAt: 20 }]), true);
    assert.equal(selfJoinedCall([{ userId: 'me', joinedAt: null }]), false);
    assert.equal(selfJoinedCall([]), false);
    assert.equal(selfJoinedCall(undefined), null);
  });

  it('shows three faces and a tile for the rest', () => {
    assert.deepEqual(callFaceStack(['a', 'b', 'c', 'd', 'e'], 3), {
      faceIds: ['a', 'b', 'c'],
      moreCount: 2,
    });
    assert.deepEqual(callFaceStack(['a', 'b'], 3), { faceIds: ['a', 'b'], moreCount: 0 });
  });
});

describe('callCardState', () => {
  it("is you're in while you are in a live call, live otherwise", () => {
    assert.equal(callCardState({ isActive: true, isInItNow: true, selfJoined: true }), 'in');
    assert.equal(callCardState({ isActive: true, isInItNow: false, selfJoined: true }), 'live');
    assert.equal(callCardState({ isActive: true, isInItNow: false, selfJoined: null }), 'live');
  });

  it('is missed only when the roster shows you never joined', () => {
    assert.equal(callCardState({ isActive: false, isInItNow: false, selfJoined: true }), 'ended');
    assert.equal(callCardState({ isActive: false, isInItNow: false, selfJoined: false }), 'missed');
    assert.equal(callCardState({ isActive: false, isInItNow: false, selfJoined: null }), 'ended');
  });
});

describe('isCallActive', () => {
  it('takes the message at its word until the call says it is over', () => {
    assert.equal(isCallActive(true, undefined), true);
    assert.equal(isCallActive(true, CallStatus.ACTIVE), true);
    assert.equal(isCallActive(true, CallStatus.IN_PROGRESS), true);
    assert.equal(isCallActive(true, CallStatus.ENDED), false);
    assert.equal(isCallActive(true, CallStatus.CANCELLED), false);
  });

  it('never revives a call the message says has ended', () => {
    assert.equal(isCallActive(false, CallStatus.ACTIVE), false);
  });
});

describe('isRoomInCall', () => {
  it('reads the room machine as useIsInCall does, nested states by their top state', () => {
    assert.equal(isRoomInCall('connecting'), true);
    assert.equal(isRoomInCall({ connected: 'nativeMode' }), true);
    assert.equal(isRoomInCall('disconnecting'), true);
    assert.equal(isRoomInCall('idle'), false);
    assert.equal(isRoomInCall({}), false);
  });
});

describe('callPeopleLabel', () => {
  it('says one person, many people, and nothing for none', () => {
    assert.equal(callPeopleLabel(1), '1 person');
    assert.equal(callPeopleLabel(4), '4 people');
    assert.equal(callPeopleLabel(0), null);
  });
});

describe('callElapsedLabel', () => {
  it('counts minutes and seconds, then hours past one', () => {
    assert.equal(callElapsedLabel(12 * 60_000 + 40_000), '12:40');
    assert.equal(callElapsedLabel(5_000), '0:05');
    assert.equal(callElapsedLabel(62 * 60_000 + 5_000), '1:02:05');
    assert.equal(callElapsedLabel(-1_000), '0:00');
  });
});

describe('callCardLine', () => {
  it('writes each card its quiet line', () => {
    assert.equal(
      callCardLine('live', { elapsedMs: 12 * 60_000, peopleCount: 4 }),
      '12 min · 4 people',
    );
    assert.equal(callCardLine('in', { elapsedMs: 12 * 60_000 + 40_000 }), "You're in · 12:40");
    assert.equal(
      callCardLine('ended', { peopleCount: 4, timesLabel: '11:20–11:34 am' }),
      '4 people · 11:20–11:34 am',
    );
    assert.equal(callCardLine('missed', { peopleCount: 4 }), 'You missed it · 4 people');
  });

  it('drops the people while unknown, and calls a call under a minute old 1 min', () => {
    assert.equal(callCardLine('live', { elapsedMs: 20_000 }), '1 min');
    assert.equal(callCardLine('ended', { timesLabel: '11:20–11:34 am' }), '11:20–11:34 am');
    assert.equal(callCardLine('missed', {}), 'You missed it');
  });
});

describe('callCardHeight', () => {
  it('sizes a going call as one row', () => {
    // 10 padding around the 18 + 16 lines, which stand taller than the 32 tile and button.
    assert.equal(callCardHeight('live'), 54);
    assert.equal(callCardHeight('in'), 54);
  });

  it('sizes an ended call as its head over the panel', () => {
    // A 36 head, 12 padding round the 20 + 16 lines, 12 down to the 40 buttons, 4 below.
    assert.equal(callCardHeight('ended'), 152);
    assert.equal(callCardHeight('missed'), 152);
  });

  it("adds the starter's header once the call is known", () => {
    // The 20 name line, its 2, and 2 more above a card.
    assert.equal(callCardHeight('live', true), 78);
    assert.equal(callCardHeight('ended', true), 176);
  });
});
