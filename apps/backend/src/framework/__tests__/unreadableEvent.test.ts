import { UnreadableString, mobilePushJob, openForClient, orgMemberNotificationEvent, type EventPayload } from '@xyne/spec';
import { eventForWire, eventFromWire } from '../unreadableEvent';
import { UnreadableResponseError } from '../unreadableResponse';

// @xyne/shared ships ESM, which jest cannot load; the boundary uses only this check from it.
jest.mock('@xyne/shared', () => ({ isCiphertextValue: (value: unknown) => typeof value === 'string' && value.startsWith('ENC:v1|') }));

const CIPHERTEXT = 'ENC:v1|dek-1|aaaa|bbbb|cccc';

function notification(extra: Partial<EventPayload<typeof orgMemberNotificationEvent>['data']> = {}): EventPayload<typeof orgMemberNotificationEvent> {
  return {
    type: 'notification_received',
    orgMemberId: 'm1',
    data: {
      id: 'n1',
      userId: 'u1',
      sourceUserId: 'u1',
      type: 'CHANNEL_MESSAGE',
      title: 'New message in #general',
      message: 'Sent a message',
      data: { channelId: 'c1' },
      createdAt: new Date('2026-12-14T10:00:00.000Z'),
      workspaceId: 'w1',
      ...extra,
    },
    timestamp: new Date('2026-12-14T10:00:01.000Z'),
  };
}

describe('unreadableEvent', () => {
  it('opens the marked field on the way out and wraps it again on the way in', () => {
    const wire = eventForWire(orgMemberNotificationEvent, notification({ preview: UnreadableString.make(CIPHERTEXT) }));
    const json = JSON.stringify(wire);
    expect(JSON.parse(json).data.preview).toBe(CIPHERTEXT);

    const received = eventFromWire(orgMemberNotificationEvent, JSON.parse(json));
    expect(received.data.preview).toBeInstanceOf(UnreadableString);
    expect(openForClient(received.data.preview as UnreadableString)).toBe(CIPHERTEXT);
    expect(received.data.createdAt).toEqual(new Date('2026-12-14T10:00:00.000Z'));
    expect(received.data.data).toEqual({ channelId: 'c1' });
  });

  it('publishes an event with no preview as it was', () => {
    const wire = JSON.parse(JSON.stringify(eventForWire(orgMemberNotificationEvent, notification())));
    expect(wire).toEqual({
      type: 'notification_received',
      orgMemberId: 'm1',
      data: {
        id: 'n1',
        userId: 'u1',
        sourceUserId: 'u1',
        type: 'CHANNEL_MESSAGE',
        title: 'New message in #general',
        message: 'Sent a message',
        data: { channelId: 'c1' },
        createdAt: '2026-12-14T10:00:00.000Z',
        workspaceId: 'w1',
      },
      timestamp: '2026-12-14T10:00:01.000Z',
    });
  });

  it('refuses an UnreadableString outside the marked field', () => {
    const stray = notification({ data: { channelId: 'c1', text: UnreadableString.make(CIPHERTEXT) } });
    expect(() => eventForWire(orgMemberNotificationEvent, stray)).toThrow(UnreadableResponseError);
    expect(() => eventForWire(orgMemberNotificationEvent, stray)).toThrow('data.data.text');
  });

  it('refuses readable text in the marked field', () => {
    const readable = notification({ preview: 'hello' as unknown as UnreadableString });
    expect(() => eventForWire(orgMemberNotificationEvent, readable)).toThrow(UnreadableResponseError);
  });

  it('refuses a payload the contract does not accept, on both sides', () => {
    const { orgMemberId: _orgMemberId, ...missing } = notification();
    expect(() => eventForWire(orgMemberNotificationEvent, missing as EventPayload<typeof orgMemberNotificationEvent>)).toThrow();
    expect(() => eventFromWire(orgMemberNotificationEvent, missing)).toThrow();
  });

  it('carries a push job, and reads one queued before the preview existed', () => {
    const job: EventPayload<typeof mobilePushJob> = {
      channel: 'mobile_push',
      userId: 'u1',
      sessionId: 's1',
      platform: 'ios',
      payload: { type: 'DIRECT_MESSAGE', title: 'Asha', message: 'Sent a message', preview: UnreadableString.make(CIPHERTEXT), metadata: { channelId: 'c1' } },
      workspaceId: 'w1',
    };
    const wire = JSON.parse(JSON.stringify(eventForWire(mobilePushJob, job)));
    expect(wire.payload.preview).toBe(CIPHERTEXT);
    expect(openForClient(eventFromWire(mobilePushJob, wire).payload.preview as UnreadableString)).toBe(CIPHERTEXT);

    const old = { channel: 'mobile_push', userId: 'u1', sessionId: 's1', token: 't', platform: 'android', payload: { type: 'DIRECT_MESSAGE', title: 'Asha', message: 'hi' } };
    expect(eventFromWire(mobilePushJob, old).payload.preview).toBeUndefined();
  });
});
