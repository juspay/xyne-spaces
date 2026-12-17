import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallRingNotification } from '@xyne/shared';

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
const NOW = new Date(2026, 11, 17, 10, 16, 20);

const form = (patch: Partial<ScheduleForm> = {}): ScheduleForm => ({
  title: 'Design sync',
  day: new Date(2026, 11, 17),
  startMinutes: 11 * 60,
  duration: 30,
  personIds: ['aria'],
  channelId: null,
  ring: true,
  email: false,
  ...patch,
});

describe('defaultStart', () => {
  it('is the next half hour', () => {
    assert.deepEqual(defaultStart(NOW), {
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
    assert.equal(quickStart(NOW, 5).startMinutes, 10 * 60 + 22);
  });

  it('lands on tomorrow past midnight', () => {
    const late = quickStart(new Date(2026, 11, 17, 23, 50), 30);
    assert.deepEqual(late, { day: new Date(2026, 11, 18), startMinutes: 20 });
  });
});

describe('days and wheels', () => {
  it('offers today and the nine days after', () => {
    const days = scheduleDays(NOW);
    assert.equal(days.length, 10);
    assert.equal(dayChipLabel(days[0]!, NOW), 'TODAY');
    assert.equal(dayChipLabel(days[1]!, NOW), 'FRI');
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
    assert.equal(whenLabel(form(), NOW), 'Today, 11:00 – 11:30');
    assert.equal(
      whenLabel(form({ day: new Date(2026, 11, 18), duration: 60 }), NOW),
      'Tomorrow, 11:00 – 12:00',
    );
    assert.equal(
      whenLabel(form({ day: new Date(2026, 11, 21) }), NOW),
      'Mon 21 Dec, 11:00 – 11:30',
    );
  });

  it('crosses midnight', () => {
    assert.equal(whenLabel(form({ startMinutes: 23 * 60 + 45 }), NOW), 'Today, 23:45 – 00:15');
  });
});

describe('scheduleProblem', () => {
  it('asks for a name, a later time, then someone', () => {
    assert.equal(scheduleProblem(form({ title: '  ' }), NOW), 'Name the call');
    assert.equal(
      scheduleProblem(form({ startMinutes: 10 * 60 + 15 }), NOW),
      'Pick a time later than now',
    );
    assert.equal(scheduleProblem(form({ personIds: [] }), NOW), 'Add people or a channel');
    assert.equal(scheduleProblem(form({ personIds: [], channelId: 'c1' }), NOW), null);
  });
});

describe('scheduleRequest', () => {
  it('sends people, a channel, or both, with the end from the duration', () => {
    const request = scheduleRequest(
      form({ title: ' Design sync ', channelId: 'c1', duration: 45 }),
    );
    const startsAt = new Date(2026, 11, 17, 11, 0).getTime();
    assert.deepEqual(request, {
      title: 'Design sync',
      startsAt,
      endsAt: startsAt + 45 * 60_000,
      channelId: 'c1',
      targetUserIds: ['aria'],
    });
  });

  it('turns off ringing and turns on email only when asked', () => {
    const request = scheduleRequest(
      form({ ring: false, email: true, personIds: [], channelId: 'c1' }),
    );
    assert.equal(request.ringNotification, CallRingNotification.DISABLED);
    assert.equal(request.notifyParticipantsByEmail, true);
    assert.equal(request.targetUserIds, undefined);
  });
});
