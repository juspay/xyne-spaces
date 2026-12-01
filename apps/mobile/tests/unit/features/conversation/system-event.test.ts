import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  systemEventNames,
  systemEventSegments,
} from '@/src/features/conversation/model/system-event';
import { systemRowKind } from '@/src/features/conversation/model/system-row';

describe('systemEventNames', () => {
  it('reads the participants and the admin', () => {
    const metadata = JSON.stringify({
      operationType: 'participants_added',
      participants: [{ userId: 'u1', userName: 'Vikram' }, { userName: ' ' }, null],
      adminUserName: 'Kunal',
    });
    assert.deepEqual(systemEventNames(metadata), ['Vikram', 'Kunal']);
  });

  it('is empty without metadata or names', () => {
    assert.deepEqual(systemEventNames(null), []);
    assert.deepEqual(systemEventNames('nope'), []);
    assert.deepEqual(systemEventNames('{"isTicketActivity":true}'), []);
  });
});

describe('systemEventSegments', () => {
  it('makes the names strong and puts the time after a dot', () => {
    assert.deepEqual(systemEventSegments('Meera joined the channel', ['Meera'], '10:04 am'), [
      { text: 'Meera', strong: true },
      { text: ' joined the channel · 10:04 am', strong: false },
    ]);
  });

  it('matches the longer of two names that share a start', () => {
    assert.deepEqual(
      systemEventSegments('Priya Raghavan was added by Priya', ['Priya', 'Priya Raghavan'], ''),
      [
        { text: 'Priya Raghavan', strong: true },
        { text: ' was added by ', strong: false },
        { text: 'Priya', strong: true },
      ],
    );
  });

  it('is all quiet when it names no one', () => {
    assert.deepEqual(systemEventSegments(' Ticket closed ', [], '9:00 am'), [
      { text: 'Ticket closed · 9:00 am', strong: false },
    ]);
  });

  it('bolds a name only as whole words, not inside a longer one', () => {
    assert.deepEqual(systemEventSegments('Annie added Ann', ['Ann'], ''), [
      { text: 'Annie added ', strong: false },
      { text: 'Ann', strong: true },
    ]);
  });

  it('treats non-Latin letters as part of a word', () => {
    assert.deepEqual(systemEventSegments('Renée joined', ['René'], ''), [
      { text: 'Renée joined', strong: false },
    ]);
  });

  it('bolds a name next to punctuation', () => {
    assert.deepEqual(systemEventSegments('Added Ann, Bo', ['Ann', 'Bo'], ''), [
      { text: 'Added ', strong: false },
      { text: 'Ann', strong: true },
      { text: ', ', strong: false },
      { text: 'Bo', strong: true },
    ]);
  });
});

describe('systemRowKind', () => {
  const facts = {
    rowKind: 'SYSTEM',
    hasRecordingPreview: false,
    isTicketActivity: false,
    isFlowJson: false,
    metadata: null,
  };

  it('draws a call as its card and any other notice as an event', () => {
    assert.equal(systemRowKind({ ...facts, metadata: '{"isCallMessage":true}' }), 'call');
    assert.equal(systemRowKind(facts), 'event');
  });

  it('keeps the classic row for recordings, flow cards, ticket activity and the not-in-channel notice', () => {
    assert.equal(systemRowKind({ ...facts, hasRecordingPreview: true }), null);
    assert.equal(systemRowKind({ ...facts, isFlowJson: true }), null);
    assert.equal(systemRowKind({ ...facts, isTicketActivity: true }), null);
    assert.equal(
      systemRowKind({ ...facts, metadata: '{"messageSubtype":"user_not_in_channel"}' }),
      null,
    );
  });

  it('leaves messages to the message row', () => {
    assert.equal(systemRowKind({ ...facts, rowKind: 'OTHER_USER' }), null);
  });
});
