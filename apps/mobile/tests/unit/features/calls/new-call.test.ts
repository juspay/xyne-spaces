import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { lockedReason, recentCallees } from '@/src/features/calls/model/new-call';

const preview = (...ids: string[]): string =>
  JSON.stringify(ids.map(userId => ({ userId, hasJoined: true })));

describe('recentCallees', () => {
  const isPublic = (id: string): boolean => id.startsWith('pub');

  it('gives a public channel for its calls and the people for any other', () => {
    const callees = recentCallees(
      [
        { channelId: 'pub-design', participantPreviewUserIds: preview('me', 'aria', 'kofi') },
        { channelId: 'dm-1', participantPreviewUserIds: preview('me', 'diego') },
        { channelId: 'group-1', participantPreviewUserIds: preview('me', 'mira', 'noor') },
      ],
      'me',
      isPublic,
    );
    assert.deepEqual(callees, [
      { kind: 'channel', id: 'pub-design' },
      { kind: 'person', id: 'diego' },
      { kind: 'person', id: 'mira' },
      { kind: 'person', id: 'noor' },
    ]);
  });

  it('lists each callee once, newest first, up to the limit', () => {
    const callees = recentCallees(
      [
        { channelId: 'dm-1', participantPreviewUserIds: preview('me', 'diego') },
        { channelId: 'dm-2', participantPreviewUserIds: preview('aria', 'me') },
        { channelId: 'dm-1', participantPreviewUserIds: preview('me', 'diego') },
        { channelId: 'dm-3', participantPreviewUserIds: preview('me', 'kofi') },
      ],
      'me',
      isPublic,
      2,
    );
    assert.deepEqual(
      callees.map(c => c.id),
      ['diego', 'aria'],
    );
  });

  it('skips calls with no preview', () => {
    assert.deepEqual(recentCallees([{ channelId: 'dm-1' }], 'me', isPublic), []);
  });
});

describe('lockedReason', () => {
  it('locks people while a channel is picked, and channels while people are', () => {
    assert.match(lockedReason('people', 0, 'mobile') ?? '', /#mobile/);
    assert.match(lockedReason('channels', 2, null) ?? '', /the 2 people/);
    assert.match(lockedReason('channels', 1, null) ?? '', /the person/);
  });

  it('locks nothing otherwise', () => {
    assert.equal(lockedReason('people', 3, null), null);
    assert.equal(lockedReason('channels', 0, 'mobile'), null);
    assert.equal(lockedReason('channels', 0, null), null);
  });
});
