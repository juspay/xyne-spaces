import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCallsList,
  dayLabel,
  durationLabel,
  elapsedLabel,
  isLiveNow,
  nextCallBadge,
  rowDetail,
  type CallsListItem,
} from '@/src/features/calls/model/calls-list';
import type { CallDisplayData } from '@/src/types/calls';

// Thu 17 Dec 2026, 10:16 local time.
// Built when a test runs, not when the file loads: other test files in this
// process set its time zone, and a date must be read in the zone it was made in.
const now = (): number => new Date(2026, 11, 17, 10, 16).getTime();
const MIN = 60_000;
const DAY = 86_400_000;

function call(id: string, patch: Partial<CallDisplayData> = {}): CallDisplayData {
  return {
    id,
    externalId: `ext-${id}`,
    status: 'ENDED',
    callType: 'AUDIO',
    channelId: null,
    createdByUserId: 'me',
    startedAt: now() - 60 * MIN,
    endedAt: now() - 50 * MIN,
    startsAt: null,
    endsAt: null,
    title: null,
    transcript: null,
    roomLink: null,
    recurringSeriesId: null,
    participants: null,
    metadata: null,
    createdAt: now() - 60 * MIN,
    channel: null,
    isOutgoing: true,
    hasJoined: true,
    userJoinedAndLeft: true,
    isMissed: false,
    didNotAnswer: false,
    isActive: false,
    isScheduled: false,
    displayTitle: id,
    statusText: '',
    participantCount: 1,
    participantAvatars: [],
    duration: null,
    durationMs: 0,
    timeAgo: '',
    isChannelCall: false,
    channelVisibility: null,
    hasSummary: false,
    hasRecording: false,
    ...patch,
  } as CallDisplayData;
}

const types = (items: CallsListItem[]): string[] => items.map(i => i.type);

describe('isLiveNow', () => {
  it('counts a live call and a scheduled call that has started but not ended', () => {
    assert.equal(isLiveNow(call('a', { isActive: true }), now()), true);
    assert.equal(
      isLiveNow(
        call('b', { isScheduled: true, startsAt: now() - 5 * MIN, endsAt: now() + 25 * MIN }),
        now(),
      ),
      true,
    );
  });

  it('leaves out a scheduled call still to start, or already over', () => {
    assert.equal(isLiveNow(call('a', { isScheduled: true, startsAt: now() + MIN }), now()), false);
    assert.equal(
      isLiveNow(
        call('b', { isScheduled: true, startsAt: now() - 60 * MIN, endsAt: now() - MIN }),
        now(),
      ),
      false,
    );
  });
});

describe('buildCallsList', () => {
  it('puts live calls first, then the next call, then earlier calls by day', () => {
    const items = buildCallsList({
      calls: [
        call('live', { isActive: true }),
        call('today', { startedAt: now() - 2 * 60 * MIN }),
        call('yesterday', { startedAt: now() - DAY }),
      ],
      upcoming: [call('soon', { isScheduled: true, startsAt: now() + 14 * MIN })],
      filter: 'all',
      now: now(),
    });
    assert.deepEqual(types(items), [
      'actions',
      'label',
      'live',
      'label',
      'next',
      'earlier-header',
      'day',
      'row',
      'day',
      'row',
    ]);
  });

  it('marks the first and last row of each day', () => {
    const items = buildCallsList({
      calls: [
        call('a', { startedAt: now() - 10 * MIN }),
        call('b', { startedAt: now() - 20 * MIN }),
        call('c', { startedAt: now() - DAY }),
      ],
      upcoming: [],
      filter: 'all',
      now: now(),
    });
    const rows = items.filter(i => i.type === 'row');
    assert.deepEqual(
      rows.map(r => [r.key, r.first, r.last]),
      [
        ['a', true, false],
        ['b', false, true],
        ['c', true, true],
      ],
    );
  });

  it('filters earlier calls only, and keeps the header when nothing matches', () => {
    const items = buildCallsList({
      calls: [call('live', { isActive: true }), call('done')],
      upcoming: [],
      filter: 'missed',
      now: now(),
    });
    assert.deepEqual(types(items), ['actions', 'label', 'live', 'earlier-header', 'empty']);
  });

  it('keeps missed and recorded calls for their filters', () => {
    const calls = [call('missed', { isMissed: true }), call('rec', { hasRecording: true })];
    const keys = (filter: 'missed' | 'recorded'): string[] =>
      buildCallsList({ calls, upcoming: [], filter, now: now() })
        .filter(i => i.type === 'row')
        .map(i => i.key);
    assert.deepEqual(keys('missed'), ['missed']);
    assert.deepEqual(keys('recorded'), ['rec']);
  });

  it('shows the actions and one empty row when there are no calls at all', () => {
    const items = buildCallsList({ calls: [], upcoming: [], filter: 'missed', now: now() });
    assert.deepEqual(types(items), ['actions', 'empty']);
    assert.equal(items[1]?.type === 'empty' && items[1].filter, 'all');
  });
});

describe('nextCallBadge', () => {
  it('counts down inside the hour', () => {
    assert.deepEqual(nextCallBadge(now() + 14 * MIN, now()), {
      top: 'IN',
      main: '14',
      bottom: 'MIN',
    });
  });

  it('shows the start time later today', () => {
    assert.deepEqual(nextCallBadge(new Date(2026, 11, 17, 15, 5).getTime(), now()), {
      top: 'AT',
      main: '3:05',
      bottom: 'PM',
    });
  });

  it('shows the date on a later day', () => {
    const badge = nextCallBadge(new Date(2026, 11, 18, 9, 0).getTime(), now());
    assert.equal(badge.main, '18');
  });
});

describe('dayLabel', () => {
  it('names today and yesterday', () => {
    assert.equal(dayLabel(now() - MIN, now()), 'Today');
    assert.equal(dayLabel(now() - DAY, now()), 'Yesterday');
  });
});

describe('elapsedLabel', () => {
  it('reads minutes, then hours and minutes', () => {
    assert.equal(elapsedLabel(now() - 30_000, now()), 'Just started');
    assert.equal(elapsedLabel(now() - 12 * MIN, now()), '12 min');
    assert.equal(elapsedLabel(now() - 65 * MIN, now()), '1 h 5 min');
  });
});

describe('rowDetail', () => {
  it('says how the call went after its time', () => {
    assert.match(rowDetail(call('a', { durationMs: 12 * MIN })), / · 12 min$/);
    assert.match(rowDetail(call('b', { isMissed: true, durationMs: 12 * MIN })), / · Missed$/);
    assert.match(rowDetail(call('c', { didNotAnswer: true })), / · No answer$/);
  });
});

describe('durationLabel', () => {
  it('reads seconds under a minute, then minutes, then hours', () => {
    assert.equal(durationLabel(40_000), '40 s');
    assert.equal(durationLabel(27 * MIN), '27 min');
    assert.equal(durationLabel(65 * MIN), '1 h 5 min');
    assert.equal(durationLabel(120 * MIN), '2 h');
  });
});
