import { AccessToken } from 'livekit-server-sdk';
import { createHash } from 'node:crypto';

const mockConfig = { livekit: { apiKey: 'key', apiSecret: 'secret' } };
const mockVerify = jest.fn();
const mockHandle = jest.fn();
const mockResolveWorkspace = jest.fn();

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/livekitGateway', () => ({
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
    mockResolveWorkspace.mockResolvedValue('ws-1');
    mockHandle.mockResolvedValue({ status: 200, body: { success: true } });
  });

  it('checks the signature for the call the body names, then handles the event in its workspace', async () => {
    mockVerify.mockResolvedValue(true);
    expect((await post('jwt')).status).toBe(200);
    expect(mockVerify).toHaveBeenCalledWith(body, 'jwt', { room: 'room-1', workspaceId: 'ws-1' });
    expect(mockHandle).toHaveBeenCalledWith('ws-1', expect.objectContaining({ event: 'room_started' }));
  });

  it('refuses a forged event, or one with no token, and handles neither', async () => {
    mockVerify.mockResolvedValue(false);
    expect((await post('forged')).status).toBe(400);
    expect((await post(undefined)).status).toBe(400);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it('answers 503 and handles nothing when the gateway cannot be asked', async () => {
    mockVerify.mockRejectedValue(new Error('connect'));
    expect((await post('jwt')).status).toBe(503);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it('neither checks nor handles an event whose room is no call, and answers as for a bad signature', async () => {
    mockVerify.mockResolvedValue(false);
    const forged = await post('forged');
    mockResolveWorkspace.mockResolvedValue(null);
    expect(await post('jwt')).toEqual(forged);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockHandle).not.toHaveBeenCalled();
  });

  it('refuses an event with no authorization header before looking up its room', async () => {
    expect((await post(undefined)).status).toBe(400);
    expect(mockResolveWorkspace).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("does not take an event signed with what this process holds: only the gateway's word counts", async () => {
    mockVerify.mockResolvedValue(false);
    const token = new AccessToken('key', 'secret', { ttl: '5m' });
    token.sha256 = createHash('sha256').update(body).digest('base64');
    expect((await post(await token.toJwt())).status).toBe(400);
    expect(mockHandle).not.toHaveBeenCalled();
  });
});
