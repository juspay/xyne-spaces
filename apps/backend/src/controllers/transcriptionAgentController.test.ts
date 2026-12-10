const findByExternalId = jest.fn();
const claimAgentDispatch = jest.fn();
const credentialsForAgent = jest.fn();
const sealKeyForAgent = jest.fn();

jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId } } }));
jest.mock('@/bypassAcl/workspace/transcriptionAgent', () => ({ answerTranscriptionAgentInCallWorkspace: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/utils/channelDefaultBoard', () => ({ resolveChannelDefaultBoard: jest.fn() }));
jest.mock('@/services/transcriptService', () => ({ transcriptService: {} }));
jest.mock('@/services/noteTakerTranscriptService', () => ({ noteTakerTranscriptService: {} }));
jest.mock('@/services/redisService', () => ({ redisService: { claimAgentDispatch } }));
jest.mock('@/queues/warmUserRegistryQueue', () => ({ computeSttHintNames: jest.fn(), STT_HINT_NAMES_REDIS_KEY: 'k' }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { credentialsForAgent, sealKeyForAgent, isUsableAgentPublicKey: () => true },
}));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn() }));
jest.mock('./ticketController', () => ({ TicketController: jest.fn() }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', IN_PROGRESS: 'IN_PROGRESS', ENDED: 'ENDED' },
  CallType: {},
  TicketStatusV2: {},
}));

import { transcriptionAgentController } from './transcriptionAgentController';

const session = (body: Record<string, unknown>) => transcriptionAgentController.callSessionAnswer('room-1', body);
const body = { publicKey: 'pk', dispatchId: 'd-1', transitKeyVersion: 2 };

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue({ externalId: 'room-1', workspaceId: 'ws-1', status: 'ACTIVE' });
  claimAgentDispatch.mockResolvedValue('claimed_by_caller');
});

describe('POST /transcriptionAgent/:callId/session', () => {
  it('relays a service-issued key as the service encrypted it, sealing nothing', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    const res = await session(body);
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 2);
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc' } });
    expect(sealKeyForAgent).not.toHaveBeenCalled();
  });

  it("seals a derived key to the job's one-time key", async () => {
    credentialsForAgent.mockResolvedValue({ key: 'derived' });
    sealKeyForAgent.mockReturnValue({ nonce: 'n', ciphertext: 'c' });
    const res = await session({ publicKey: 'pk', dispatchId: 'd-1' });
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), undefined);
    expect(sealKeyForAgent).toHaveBeenCalledWith('room-1', 'derived', 'pk');
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: true, sealedKey: { nonce: 'n', ciphertext: 'c' } } });
  });

  it('fetches no key for a dispatch the caller did not claim', async () => {
    claimAgentDispatch.mockResolvedValue('claimed');
    const res = await session(body);
    expect(res.status).toBe(403);
    expect(credentialsForAgent).not.toHaveBeenCalled();
  });

  it('rejects a transit key version that is not a positive integer', async () => {
    const res = await session({ ...body, transitKeyVersion: 0 });
    expect(res.status).toBe(400);
    expect(credentialsForAgent).not.toHaveBeenCalled();
  });
});
