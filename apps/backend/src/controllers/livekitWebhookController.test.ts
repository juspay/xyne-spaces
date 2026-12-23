import { AccessToken } from 'livekit-server-sdk';
import { createHash } from 'node:crypto';

const mockConfig = { livekit: { apiKey: 'key', apiSecret: 'secret', signing: 'gateway' } };
const mockVerify = jest.fn();
const mockHandle = jest.fn();
const mockResolveWorkspace = jest.fn();

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/livekitGateway', () => ({
  gatewaySigns: () => mockConfig.livekit.signing === 'gateway',
  gatewayVerifiesWebhook: (...args: unknown[]) => mockVerify(...args),
}));
jest.mock('@/bypassAcl/appCoreServices', () => ({ handleLivekitWebhookEventInCallWorkspaceData: (...args: unknown[]) => mockHandle(...args) }));
jest.mock('@/bypassAcl/tenantUtils', () => ({ resolveWorkspaceIdFromModel: (...args: unknown[]) => mockResolveWorkspace(...args) }));
jest.mock('@/bypassAcl/transactions/livekitWebhookController', () => ({}));
jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: jest.fn() }, db: {} }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@xyne/shared', () => ({ CallOrigin: {}, CallStatus: {}, CallType: {}, InvitationResponse: {} }));
jest.mock('@/services/callSideEffectService', () => ({}));
jest.mock('@/services/callActivationService', () => ({}));
jest.mock('./livekitWebhookACL', () => ({}));
jest.mock('@/services/transcriptService', () => ({}));
jest.mock('@/services/liveKitService', () => ({}));
jest.mock('@/services/callHostControlService', () => ({}));
jest.mock('@/services/callHostControlUtils', () => ({}));
jest.mock('@/services/callRecordingService', () => ({}));
jest.mock('@/automations/triggers/call.trigger', () => ({}));
jest.mock('@/controllers/noteTakerWebhookController', () => ({}));
jest.mock('@/services/userActivityStatusService', () => ({}));

import { LiveKitWebhookController } from './livekitWebhookController';

const body = Buffer.from(JSON.stringify({ event: 'room_started', room: { name: 'room-1' } }));
const post = (authorization?: string) => new LiveKitWebhookController().processWebhook(body, 'application/webhook+json', authorization);

describe('LiveKit webhook signatures', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfig.livekit.signing = 'gateway';
    mockResolveWorkspace.mockResolvedValue(null);
  });

  it('handles an event the gateway says LiveKit signed', async () => {
    mockVerify.mockResolvedValue(true);
    expect((await post('jwt')).status).toBe(200);
    expect(mockVerify).toHaveBeenCalledWith(body, 'jwt');
    expect(mockResolveWorkspace).toHaveBeenCalled();
  });

  it('refuses a forged event, or one with no token, and handles neither', async () => {
    mockVerify.mockResolvedValue(false);
    expect((await post('forged')).status).toBe(400);
    expect((await post(undefined)).status).toBe(400);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockResolveWorkspace).not.toHaveBeenCalled();
  });

  it('answers 503 and handles nothing when the gateway cannot be asked', async () => {
    mockVerify.mockRejectedValue(new Error('connect'));
    expect((await post('jwt')).status).toBe(503);
    expect(mockResolveWorkspace).not.toHaveBeenCalled();
  });

  it('checks the signature itself when it signs locally', async () => {
    mockConfig.livekit.signing = 'local';
    const token = new AccessToken('key', 'secret', { ttl: '5m' });
    token.sha256 = createHash('sha256').update(body).digest('base64');
    expect((await post(await token.toJwt())).status).toBe(200);
    expect((await post('forged')).status).toBe(400);
    expect(mockVerify).not.toHaveBeenCalled();
  });
});
