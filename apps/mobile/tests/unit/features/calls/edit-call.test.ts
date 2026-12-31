import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallRingNotification } from '@xyne/shared';

import { editPrefill } from '@/src/features/calls/model/edit-call';
import { presetRecurrence } from '@/src/features/calls/model/recurrence';
import { editProblem, editRequest, type ScheduleForm } from '@/src/features/calls/model/schedule';

// Built when a test runs, not when the file loads: other test files in this
// process set its time zone, and a date must be read in the zone it was made in.
const start = (): number => new Date(2026, 11, 18, 9, 30).getTime();
const call = (): Parameters<typeof editPrefill>[0] => ({
  title: 'Design sync',
  startsAt: start(),
  endsAt: start() + 50 * 60_000,
  createdByUserId: 'me',
  callUpdatesChannel: 'c2',
});
const ROWS = [
  { userId: 'me', isExternal: false, ringNotification: CallRingNotification.DISABLED },
  { userId: 'aria', isExternal: false },
  { userId: 'x', isExternal: true, email: 'B@x.com' },
  { userId: 'y', isExternal: true, email: 'a@x.com' },
];

describe('editPrefill', () => {
  it('reads the call back into the form', () => {
    assert.deepEqual(editPrefill(call(), ROWS, 'me', false), {
      title: 'Design sync',
      day: new Date(2026, 11, 18),
      startMinutes: 9 * 60 + 30,
      duration: 50,
      personIds: ['aria'],
      guests: ['a@x.com', 'b@x.com'],
      ring: false,
      postUpdates: true,
      updatesChannelId: 'c2',
    });
  });

  it('leaves people to the channel when the call is in one I can see', () => {
    assert.deepEqual(editPrefill(call(), ROWS, 'me', true).personIds, []);
  });
});

const form = (patch: Partial<ScheduleForm> = {}): ScheduleForm => ({
  title: ' Design sync ',
  day: new Date(2026, 11, 18),
  startMinutes: 9 * 60 + 30,
  duration: 50,
  personIds: ['aria'],
  channelId: null,
  guests: ['g@x.com'],
  ring: true,
  email: false,
  repeat: null,
  postUpdates: false,
  updatesChannelId: null,
  ...patch,
});

describe('editRequest', () => {
  const target = { externalId: 'ext-1', seriesId: null, applyToSeries: false };

  it('saves one call as the web app does', () => {
    assert.deepEqual(editRequest(form(), 'Asia/Kolkata', target), {
      kind: 'call',
      id: 'ext-1',
      request: {
        title: 'Design sync',
        targetUserIds: ['aria'],
        externalInvitees: ['g@x.com'],
        ringNotification: null,
        startsAt: start(),
        endsAt: start() + 50 * 60_000,
      },
    });
  });

  it('sends an empty guest list and people list so taking everyone off sticks', () => {
    const { request } = editRequest(form({ personIds: [], guests: [] }), 'Asia/Kolkata', target);
    assert.deepEqual(request.targetUserIds, []);
    assert.deepEqual(request.externalInvitees, []);
    const inChannel = editRequest(
      form({ personIds: [], channelId: 'c1', ring: false }),
      'Asia/Kolkata',
      target,
    );
    assert.equal(inChannel.request.targetUserIds, undefined);
    assert.equal(inChannel.request.ringNotification, CallRingNotification.DISABLED);
  });

  it('saves to the series only when asked, with its pattern', () => {
    const repeat = presetRecurrence('daily', new Date(start()))!;
    const seriesTarget = { externalId: 'ext-1', seriesId: 's1', applyToSeries: true };
    const saved = editRequest(form({ repeat }), 'Asia/Kolkata', seriesTarget);
    assert.equal(saved.kind, 'series');
    assert.equal(saved.id, 's1');
    if (saved.kind !== 'series') return;
    assert.equal(saved.request.recurrenceRule, 'FREQ=DAILY');
    assert.equal(saved.request.startTime, '09:30');
    assert.equal(saved.request.endTime, '10:20');
    assert.equal(saved.request.startsOn, start());
    // Not asked: just this call, and no pattern goes.
    const one = editRequest(form({ repeat }), 'Asia/Kolkata', {
      ...seriesTarget,
      applyToSeries: false,
    });
    assert.equal(one.kind, 'call');
    assert.equal('recurrenceRule' in one.request, false);
  });
  it('never saves a series edit with no repeat to just this call', () => {
    const seriesTarget = { externalId: 'ext-1', seriesId: 's1', applyToSeries: true };
    // "Does not repeat" with the whole series chosen: say so, instead of changing one call.
    assert.equal(
      editProblem(form({ repeat: null }), seriesTarget),
      'Choose how the series repeats, or apply this to only this call',
    );
    assert.throws(() => editRequest(form({ repeat: null }), 'Asia/Kolkata', seriesTarget));
    // Just this call, or a call with no series: nothing to stop.
    assert.equal(
      editProblem(form({ repeat: null }), { ...seriesTarget, applyToSeries: false }),
      null,
    );
    assert.equal(editProblem(form({ repeat: null }), { ...seriesTarget, seriesId: null }), null);
  });
});
