import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallRingNotification } from '@xyne/shared';

import { presetRecurrence } from '@/src/features/calls/model/recurrence';
import {
  atMinutes,
  clockLabel,
  dayChipLabel,
  defaultStart,
  fromWheels,
  quickStart,
  scheduleDays,
  scheduleProblem,
  scheduleRequest,
  whenLabel,
  wheelIndexes,
  type ScheduleForm,
} from '@/src/features/calls/model/schedule';

// Thu 17 Dec 2026, 10:16 local.
// Built when a test runs, not when the file loads: other test files in this
// process set its time zone, and a date must be read in the zone it was made in.
const now = (): Date => new Date(2026, 11, 17, 10, 16, 20);

const form = (patch: Partial<ScheduleForm> = {}): ScheduleForm => ({
  title: 'Design sync',
  day: new Date(2026, 11, 17),
  startMinutes: 11 * 60,
  duration: 30,
  personIds: ['aria'],
  channelId: null,
  guests: [],
  ring: true,
  email: false,
  repeat: null,
  postUpdates: false,
  updatesChannelId: null,
  ...patch,
});

describe('defaultStart', () => {
  it('is the next half hour', () => {
    assert.deepEqual(defaultStart(now()), {
      day: new Date(2026, 11, 17),
      startMinutes: 10 * 60 + 30,
    });
    assert.equal(defaultStart(new Date(2026, 11, 17, 10, 45)).startMinutes, 11 * 60);
  });

  it('rolls to tomorrow late at night', () => {
    assert.deepEqual(defaultStart(new Date(2026, 11, 17, 23, 40)), {
      day: new Date(2026, 11, 18),
      startMinutes: 0,
    });
  });
});

describe('quickStart', () => {
  it('rounds up to the next whole minute', () => {
    assert.equal(quickStart(now(), 5).startMinutes, 10 * 60 + 22);
  });

  it('lands on tomorrow past midnight', () => {
    const late = quickStart(new Date(2026, 11, 17, 23, 50), 30);
    assert.deepEqual(late, { day: new Date(2026, 11, 18), startMinutes: 20 });
  });
});

describe('days and wheels', () => {
  it('offers today and the nine days after', () => {
    const days = scheduleDays(now());
    assert.equal(days.length, 10);
    assert.equal(dayChipLabel(days[0]!, now()), 'TODAY');
    assert.equal(dayChipLabel(days[1]!, now()), 'FRI');
    assert.equal(days[9]!.getDate(), 26);
  });

  it('maps a start to the wheels and back', () => {
    assert.deepEqual(wheelIndexes(14 * 60 + 35), { hour: 14, minute: 7 });
    assert.deepEqual(wheelIndexes(10 * 60 + 22), { hour: 10, minute: 4 });
    assert.equal(fromWheels(14, 7), 14 * 60 + 35);
    assert.equal(clockLabel(9 * 60 + 5), '09:05');
  });

  it('builds a moment from the day and minutes', () => {
    assert.equal(
      atMinutes(new Date(2026, 11, 18), 90).getTime(),
      new Date(2026, 11, 18, 1, 30).getTime(),
    );
  });
});

describe('whenLabel', () => {
  it('names today, tomorrow and later days', () => {
    assert.equal(whenLabel(form(), now()), 'Today, 11:00 – 11:30');
    assert.equal(
      whenLabel(form({ day: new Date(2026, 11, 18), duration: 60 }), now()),
      'Tomorrow, 11:00 – 12:00',
    );
    assert.equal(
      whenLabel(form({ day: new Date(2026, 11, 21) }), now()),
      'Mon 21 Dec, 11:00 – 11:30',
    );
  });

  it('crosses midnight', () => {
    assert.equal(whenLabel(form({ startMinutes: 23 * 60 + 45 }), now()), 'Today, 23:45 – 00:15');
  });
});

describe('scheduleProblem', () => {
  it('asks for a name, a later time, then someone', () => {
    assert.equal(scheduleProblem(form({ title: '  ' }), now()), 'Name the call');
    assert.equal(
      scheduleProblem(form({ startMinutes: 10 * 60 + 15 }), now()),
      'Pick a time later than now',
    );
    assert.equal(
      scheduleProblem(form({ personIds: [] }), now()),
      'Add people, a channel or a guest',
    );
    assert.equal(scheduleProblem(form({ personIds: [], channelId: 'c1' }), now()), null);
    assert.equal(scheduleProblem(form({ personIds: [], guests: ['g@x.com'] }), now()), null);
  });

  it('wants a channel once call updates are on', () => {
    assert.equal(
      scheduleProblem(form({ postUpdates: true }), now()),
      'Pick a channel for call updates',
    );
    assert.equal(scheduleProblem(form({ postUpdates: true, updatesChannelId: 'c2' }), now()), null);
  });

  it('keeps a repeating call before midnight, with a day to repeat on', () => {
    const weekly = presetRecurrence('custom', now())!;
    assert.equal(
      scheduleProblem(form({ repeat: { ...weekly, days: [] } }), now()),
      'Pick a day to repeat on',
    );
    assert.equal(
      scheduleProblem(form({ repeat: weekly, startMinutes: 23 * 60 + 30 }), now()),
      'A repeating call has to end before midnight',
    );
    // Once, it may cross midnight.
    assert.equal(scheduleProblem(form({ startMinutes: 23 * 60 + 30 }), now()), null);
  });
});

describe('scheduleRequest', () => {
  it('sends people, a channel, or both, with the end from the duration', () => {
    const submission = scheduleRequest(
      form({ title: ' Design sync ', channelId: 'c1', duration: 45 }),
      'Asia/Kolkata',
    );
    const startsAt = new Date(2026, 11, 17, 11, 0).getTime();
    assert.deepEqual(submission, {
      kind: 'once',
      request: {
        title: 'Design sync',
        startsAt,
        endsAt: startsAt + 45 * 60_000,
        channelId: 'c1',
        targetUserIds: ['aria'],
      },
    });
  });

  it('turns off ringing and turns on email only when asked', () => {
    const { request } = scheduleRequest(
      form({ ring: false, email: true, personIds: [], channelId: 'c1' }),
      'Asia/Kolkata',
    );
    assert.equal(request.ringNotification, CallRingNotification.DISABLED);
    assert.equal(request.notifyParticipantsByEmail, true);
    assert.equal(request.targetUserIds, undefined);
  });

  it("invites guests with the web app's email, and posts updates where asked", () => {
    const { request } = scheduleRequest(
      form({ guests: ['g@x.com'], postUpdates: true, updatesChannelId: 'c2' }),
      'Asia/Kolkata',
    );
    assert.deepEqual(request.externalInvitees, ['g@x.com']);
    assert.equal(request.invitation?.timezone, 'Asia/Kolkata');
    assert.match(request.invitation?.bodyHtml ?? '', /invited to a call/);
    assert.equal(request.callUpdatesChannel, 'c2');
    assert.equal(
      'externalInviteDelivery' in request && request.externalInviteDelivery,
      'standalone',
    );
    // Turned off, the channel picked earlier isn't sent.
    const off = scheduleRequest(form({ updatesChannelId: 'c2' }), 'Asia/Kolkata');
    assert.equal(off.request.callUpdatesChannel, undefined);
  });

  it('sends a repeating call as a series, in local times', () => {
    const repeat = {
      ...presetRecurrence('custom', now())!,
      ends: 'on' as const,
      endsOn: new Date(2027, 0, 31),
    };
    const submission = scheduleRequest(form({ repeat, guests: ['g@x.com'] }), 'Asia/Kolkata');
    assert.equal(submission.kind, 'series');
    if (submission.kind !== 'series') return;
    const { request } = submission;
    assert.equal(request.recurrenceRule, 'FREQ=WEEKLY;BYDAY=TH');
    assert.equal(request.startTime, '11:00');
    assert.equal(request.endTime, '11:30');
    assert.equal(request.timezone, 'Asia/Kolkata');
    assert.equal(request.startsOn, new Date(2026, 11, 17, 11, 0).getTime());
    // The whole last day counts.
    assert.equal(request.endsOn, new Date(2027, 0, 31, 23, 59, 59, 999).getTime());
    assert.deepEqual(request.externalInvitees, ['g@x.com']);
    assert.equal('externalInviteDelivery' in request, false);
  });
});
