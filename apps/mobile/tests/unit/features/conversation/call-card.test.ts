import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  callCardModel,
  callLengthLabel,
  callTimesLabel,
  parseCallMetadata,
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
  it('reads a call still going as live', () => {
    assert.deepEqual(callCardModel({ isCallMessage: true, operation: 'call_active' }, at(11, 20)), {
      state: 'live',
      title: 'Call',
      startedLabel: 'Started 11:20 am',
    });
  });

  it('reads any other stage as ended, with its length and times', () => {
    assert.deepEqual(
      callCardModel(
        { isCallMessage: true, callTitle: ' Retry fix huddle ', durationMs: 14 * 60_000 },
        at(11, 20),
      ),
      {
        state: 'ended',
        title: 'Retry fix huddle',
        lengthLabel: '14 min',
        timesLabel: '11:20–11:34 am',
      },
    );
  });

  it('leaves the length out when the message has none', () => {
    const model = callCardModel({ isCallMessage: true, operation: 'call_ended' }, at(9, 5));
    assert.deepEqual(model, {
      state: 'ended',
      title: 'Call',
      lengthLabel: null,
      timesLabel: '9:05 am',
    });
  });
});
