import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { UnreadableString, mobilePushJob, openForClient, orgMemberNotificationEvent, unreadableEventPaths } from '../dist/index.js';

const CIPHERTEXT = 'ENC:v1|dek-1|aaaa|bbbb|cccc';

test('an event lists its unreadable fields at any depth', () => {
  assert.deepEqual(unreadableEventPaths(orgMemberNotificationEvent), [['data', 'preview']]);
  assert.deepEqual(unreadableEventPaths(mobilePushJob), [['payload', 'preview']]);
});

test('parsing an event wraps its unreadable fields and turns JSON dates back into dates', () => {
  const wire = JSON.parse(
    JSON.stringify({
      type: 'notification_received',
      orgMemberId: 'm1',
      data: {
        id: 'n1',
        userId: 'u1',
        sourceUserId: 'u1',
        type: 'CHANNEL_MESSAGE',
        title: 'New message in #general',
        message: 'Sent a message',
        preview: CIPHERTEXT,
        data: { channelId: 'c1' },
        createdAt: new Date('2026-12-14T10:00:00.000Z'),
        unknownField: 'dropped',
      },
      timestamp: new Date('2026-12-14T10:00:01.000Z'),
    }),
  );
  const event = orgMemberNotificationEvent.payload.parse(wire);
  assert.ok(event.data.preview instanceof UnreadableString);
  assert.equal(openForClient(event.data.preview), CIPHERTEXT);
  assert.equal(event.data.message, 'Sent a message');
  assert.deepEqual(event.data.data, { channelId: 'c1' });
  assert.equal(event.timestamp.toISOString(), '2026-12-14T10:00:01.000Z');
  assert.equal(event.data.createdAt.toISOString(), '2026-12-14T10:00:00.000Z');
  assert.ok(!('unknownField' in event.data));
});

test('an event without a preview parses, and one missing a required field does not', () => {
  const job = { channel: 'mobile_push', userId: 'u1', sessionId: 's1', platform: 'ios', payload: { type: 'DM', title: 't', message: 'm' } };
  assert.equal(mobilePushJob.payload.parse(job).payload.preview, undefined);
  assert.throws(() => mobilePushJob.payload.parse({ ...job, sessionId: undefined }));
});
