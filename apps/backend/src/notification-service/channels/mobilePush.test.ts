import { UnreadableString } from '@xyne/spec';

const dispatchToFcmDirect = jest.fn();
jest.mock('@/services/fcmService', () => ({ fcmPushService: { isSendEnabled: () => true, dispatchToFcmDirect } }));
jest.mock('@/bypassAcl/mobilePushServices', () => ({
  resolveRecipientPushTokens: jest.fn().mockResolvedValue({ token: 'fcm-token', platform: 'android' }),
  clearRecipientPushToken: jest.fn(),
}));
jest.mock('@/services/apnsService', () => ({ apnsService: { isSendEnabled: () => false } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/otel', () => ({ getCallNotifications: () => ({ add: jest.fn() }) }));
jest.mock('@/config/env', () => ({ config: { frontendUrl: 'https://app.example.com', externalCallInviteBaseUrl: 'https://call.example.com' } }));

import { MobilePushChannel } from './mobilePush';
import { DeliveryChannel, type MobilePushJobData } from '../types';

const job = (over: Partial<MobilePushJobData> = {}, preview?: UnreadableString): MobilePushJobData => ({
  channel: DeliveryChannel.MOBILE_PUSH,
  userId: 'u-1',
  sessionId: 's-1',
  platform: 'android',
  payload: { type: 'DIRECT_MESSAGE', title: 'Asha', message: 'Sent a message', preview },
  ...over,
});

beforeEach(() => jest.clearAllMocks());

describe('MobilePushChannel.deliver', () => {
  it('sends the preview it is given, with the workspace of the login it is encrypted for', async () => {
    const result = await new MobilePushChannel().deliver(
      job({ workspaceLogin: { id: 'wa-1', workspaceId: 'ws-1' } }, UnreadableString.make('ENC:v1|tk-1|cccc')),
    );
    expect(result.success).toBe(true);
    expect(dispatchToFcmDirect.mock.calls[0][1]).toMatchObject({
      message: 'Sent a message',
      encryptedPreview: { value: 'ENC:v1|tk-1|cccc', workspaceId: 'ws-1' },
    });
  });

  it('sends no preview when the job has none, or has no workspace login', async () => {
    await new MobilePushChannel().deliver(job({ workspaceLogin: { id: 'wa-1', workspaceId: 'ws-1' } }));
    await new MobilePushChannel().deliver(job({}, UnreadableString.make('ENC:v1|tk-1|cccc')));
    for (const call of dispatchToFcmDirect.mock.calls) {
      expect(call[1].encryptedPreview).toBeUndefined();
    }
  });
});
