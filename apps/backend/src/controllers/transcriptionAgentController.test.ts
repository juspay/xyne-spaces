const findByExternalId = jest.fn();
const claimAgentDispatch = jest.fn();
const credentialsForAgent = jest.fn();
const credentialsForVoiceAgent = jest.fn();
const sealKeyForAgent = jest.fn();
const sealCallStorageKey = jest.fn();
const openTranscriptionSession = jest.fn();
const isServiceKeyedForJoin = jest.fn();
const mockConfig = { jwt: { secret: 'test-secret-that-is-long-enough-for-hs256' }, internal: { transcriptSealingEnabled: false, transitProxyEgressKeyVersion: 3 } };
const updateCall = jest.fn();
const findHeadMessageByCallId = jest.fn();
const enqueue = jest.fn();

jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: jest.fn() } }));
jest.mock('@/database/repositories', () => ({
  repositories: { calls: { findByExternalId, update: updateCall }, messages: { findHeadMessageByCallId } },
}));
jest.mock('@/queues/transcriptReadyQueue', () => ({ transcriptReadyQueue: { enqueue } }));
jest.mock('@/bypassAcl/workspace/transcriptionAgent', () => ({ answerTranscriptionAgentInCallWorkspace: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/utils/channelDefaultBoard', () => ({ resolveChannelDefaultBoard: jest.fn() }));
jest.mock('@/services/redisService', () => ({ redisService: {} }));
jest.mock('@/bypassAcl/agentDispatchServices', () => ({ claimAgentDispatch }));
jest.mock('@/queues/warmUserRegistryQueue', () => ({ computeSttHintNames: jest.fn(), STT_HINT_NAMES_REDIS_KEY: 'k' }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { credentialsForAgent, credentialsForVoiceAgent, sealKeyForAgent, isServiceKeyedForJoin, isUsableAgentPublicKey: () => true },
}));
jest.mock('@/bypassAcl/callServices', () => ({
  pinCallEncryptionKeyVersion: jest.fn(),
  findCallInItsWorkspace: jest.fn(),
}));
jest.mock('./ticketController', () => ({ TicketController: jest.fn() }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ sealCallStorageKey, openTranscriptionSession }) }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', IN_PROGRESS: 'IN_PROGRESS', ENDED: 'ENDED' },
  CallType: { HEADLESS: 'HEADLESS' },
  TicketStatusV2: {},
}));

import { internalApi } from '@xyne/spec';
import { answerTranscriptionAgentInCallWorkspace } from '@/bypassAcl/workspace/transcriptionAgent';
import { findCallInItsWorkspace } from '@/bypassAcl/callServices';
import { signAgentSession, type AgentDispatchRole } from '@/services/scopedTokenService';
import { transcriptionAgentController } from './transcriptionAgentController';

const session = (body: Record<string, unknown>) => transcriptionAgentController.callSessionAnswer('room-1', body);
const body = { publicKey: 'pk', dispatchId: 'd-1', transitKeyVersion: 2 };
const dispatchedAs = (role: AgentDispatchRole) => claimAgentDispatch.mockResolvedValue({ outcome: 'claimed_by_caller', role });

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue({ externalId: 'room-1', workspaceId: 'ws-1', status: 'ACTIVE' });
  dispatchedAs('transcription');
  mockConfig.internal.transcriptSealingEnabled = false;
});

describe('POST /transcriptionAgent/:callId/session', () => {
  it('relays a service-issued key as the service encrypted it, sealing nothing', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    const res = await session(body);
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 2);
    expect(res).toEqual({ status: 200, body: { success: true, sessionToken: expect.any(String), encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc' } });
    expect(sealKeyForAgent).not.toHaveBeenCalled();
  });

  it("seals a derived key to the job's one-time key", async () => {
    credentialsForAgent.mockResolvedValue({ key: 'derived' });
    sealKeyForAgent.mockReturnValue({ nonce: 'n', ciphertext: 'c' });
    const res = await session({ publicKey: 'pk', dispatchId: 'd-1' });
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), undefined);
    expect(sealKeyForAgent).toHaveBeenCalledWith('room-1', 'derived', 'pk');
    expect(res).toEqual({ status: 200, body: { success: true, sessionToken: expect.any(String), encrypted: true, sealedKey: { nonce: 'n', ciphertext: 'c' } } });
  });

  it('fetches no key for a dispatch the caller did not claim', async () => {
    claimAgentDispatch.mockResolvedValue({ outcome: 'claimed' });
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

describe('POST /transcriptionAgent/:callId/session with TRANSCRIPT_SEALING_ENABLED', () => {
  const transcriptKey = { wrappedKey: 'ENC:v1|dek|w', grant: 'g', keyVersion: 1 };
  // As the agent gets it: the wrapped key base64-encoded, so the answer holds no stored ciphertext.
  const relayed = { wrappedKeyBase64: Buffer.from('ENC:v1|dek|w').toString('base64'), grant: 'g', keyVersion: 1 };

  beforeEach(() => {
    mockConfig.internal.transcriptSealingEnabled = true;
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
  });

  it("relays the call's transcript key grant for the agent's pinned key", async () => {
    sealCallStorageKey.mockResolvedValue(transcriptKey);
    const res = await session(body);
    expect(sealCallStorageKey).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      callId: 'room-1',
      proxyClient: { role: 'transcription', version: 2 },
    });
    expect(res).toEqual({
      status: 200,
      body: { success: true, sessionToken: expect.any(String), encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc', transcriptKey: relayed },
    });
    // The typed answer step refuses storage (non-`tk-`) ciphertext to the agent, which names no
    // transit key (framework/answerEncryption.ts): the answer must hold none.
    const values = JSON.stringify(res.body).match(/"ENC:v\d+\|[^"]*"/g) ?? [];
    expect(values.filter(v => !v.startsWith('"ENC:v1|tk-'))).toEqual([]);
  });

  it('relays it for an unencrypted call too: the transcript is sealed either way', async () => {
    credentialsForAgent.mockResolvedValue(undefined);
    sealCallStorageKey.mockResolvedValue(transcriptKey);
    const res = await session(body);
    expect(res).toEqual({ status: 200, body: { success: true, sessionToken: expect.any(String), encrypted: false, transcriptKey: relayed } });
  });

  it('refuses an agent without a pinned transit key (it could only store plaintext)', async () => {
    const res = await session({ publicKey: 'pk', dispatchId: 'd-1' });
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe('transcript_key_unavailable');
    expect(sealCallStorageKey).not.toHaveBeenCalled();
  });

  it('answers 503 (the agent retries) when the encryption service fails', async () => {
    sealCallStorageKey.mockRejectedValue(new Error('down'));
    const res = await session(body);
    expect(res.status).toBe(503);
    expect(credentialsForAgent).not.toHaveBeenCalled();
  });

  it("sends Xyne Colleague no transcript key: it stores none, and its own key could not open the grant", async () => {
    dispatchedAs('voice-agent');
    credentialsForVoiceAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-9|xyz' });
    const res = await session(body);
    expect(sealCallStorageKey).not.toHaveBeenCalled();
    expect(credentialsForAgent).not.toHaveBeenCalled();
    expect(credentialsForVoiceAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 2);
    expect(res).toEqual({ status: 200, body: { success: true, sessionToken: expect.any(String), encrypted: true, encryptedKey: 'ENC:v1|tk-9|xyz' } });
  });

  describe('for the call agent of the split pipeline (dispatch role media)', () => {
    const split = { mediaKey: 'ENC:v1|tk-4|m', sttTarget: 'ENC:v1|tk-4|s', grant: '4.g' };
    const ask = { publicKey: 'pk', dispatchId: 'd-1' };
    beforeEach(() => {
      dispatchedAs('media');
      isServiceKeyedForJoin.mockResolvedValue(true);
      openTranscriptionSession.mockResolvedValue(split);
    });

    it('relays what the other services open, and no key of the agent', async () => {
      const res = await session(ask);
      expect(res).toEqual({ status: 200, body: { success: true, sessionToken: expect.any(String), encrypted: true, ...split } });
      // The route sends what its contract lets through.
      expect(internalApi.transcriptionAgent.session.response.parse(res.body)).toEqual(res.body);
      expect(openTranscriptionSession).toHaveBeenCalledWith({ workspaceId: 'ws-1', callId: 'room-1', proxyClient: { role: 'egress', version: 3 } });
      expect(credentialsForAgent).not.toHaveBeenCalled();
      expect(sealCallStorageKey).not.toHaveBeenCalled();
    });

    it('refuses a call the encryption service does not key, and one whose transcript is not sealed', async () => {
      isServiceKeyedForJoin.mockResolvedValue(false);
      expect((await session(ask)).status).toBe(409);
      isServiceKeyedForJoin.mockResolvedValue(true);
      mockConfig.internal.transcriptSealingEnabled = false;
      expect((await session(ask)).status).toBe(409);
      expect(openTranscriptionSession).not.toHaveBeenCalled();
    });

    it('can be retried while the encryption service is down', async () => {
      openTranscriptionSession.mockRejectedValue(new Error('down'));
      expect((await session(ask)).status).toBe(503);
    });

    it('gets no key by asking as the transcription agent does, even for a call whose key the backend derives', async () => {
      isServiceKeyedForJoin.mockResolvedValue(false);
      credentialsForAgent.mockResolvedValue({ key: 'derived' });
      const res = await session({ ...ask, transitKeyVersion: 2 });
      expect(res.status).toBe(409);
      expect(res.body).not.toHaveProperty('sealedKey');
      expect(credentialsForAgent).not.toHaveBeenCalled();
    });
  });

  it('sends no transcript key with the flag off', async () => {
    mockConfig.internal.transcriptSealingEnabled = false;
    const res = await session(body);
    expect(res.body.transcriptKey).toBeUndefined();
    expect(sealCallStorageKey).not.toHaveBeenCalled();
  });
});

describe('POST /transcription-agent/:callId/transcript-ready', () => {
  const ready = (b: Record<string, unknown>) => transcriptionAgentController.transcriptReadyAnswer('room-1', b);
  const sealed = { path: 'transcriptions/room-1.sealed', stats: { entryCount: 12 } };

  beforeEach(() => {
    findByExternalId.mockResolvedValue({ id: 'c-1', externalId: 'room-1', callType: 'AUDIO', metadata: { a: 1 } });
    findHeadMessageByCallId.mockResolvedValue({ messageId: 'm-1' });
    enqueue.mockResolvedValue(true);
  });

  it('answers once the processing is queued, a sealed transcript keyed by its entry count', async () => {
    expect(await ready({ hasTranscript: true, sealed })).toEqual({ status: 200, body: { success: true, message: 'Transcript queued' } });
    expect(enqueue).toHaveBeenCalledWith({ callId: 'room-1', hasTranscript: true }, 12);
  });

  it('accepts a duplicate without queueing it twice', async () => {
    enqueue.mockResolvedValue(false);
    expect(await ready({ hasTranscript: true, sealed })).toEqual({ status: 200, body: { success: true, message: 'Transcript already queued' } });
  });

  it('answers 500 when it cannot queue, so the agent retries', async () => {
    enqueue.mockRejectedValue(new Error('redis down'));
    expect((await ready({ hasTranscript: true, sealed })).status).toBe(500);
  });

  it('refuses a live call with no call message, and queues a note-taker recording without one', async () => {
    findHeadMessageByCallId.mockResolvedValue(null);
    expect((await ready({ hasTranscript: true })).status).toBe(404);
    findByExternalId.mockResolvedValue({ id: 'c-1', externalId: 'room-1', callType: 'HEADLESS', metadata: {} });
    expect((await ready({ hasTranscript: true })).status).toBe(200);
    expect(enqueue).toHaveBeenCalledWith({ callId: 'room-1', hasTranscript: true }, undefined);
  });

  it('logs, without writing the call, that a session could not store its transcript', async () => {
    await ready({ hasTranscript: false, notStored: { reason: 'base_load_failed' } });
    expect(updateCall).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith({ callId: 'room-1', hasTranscript: false }, undefined);
  });

  it('refuses a notStored reason that is not a plain code', async () => {
    expect((await ready({ hasTranscript: false, notStored: { reason: 'x\nforged' } })).status).toBe(400);
  });
});

describe('requests after /session', () => {
  const request = { kind: 'searchUsers', callId: 'room-1', query: { q: 'a' } } as const;
  const answer = jest.mocked(answerTranscriptionAgentInCallWorkspace);
  const token = (callId: string, role: AgentDispatchRole) => signAgentSession({ callId, dispatchId: 'd-1', role });

  beforeEach(() => {
    answer.mockResolvedValue({ status: 200, body: { users: [] } });
    jest.mocked(findCallInItsWorkspace).mockResolvedValue({ externalId: 'room-1' } as never);
  });

  it("answers the call's own agent", async () => {
    expect((await transcriptionAgentController.inCallWorkspace('room-1', request, token('room-1', 'transcription'))).status).toBe(200);
  });

  it("refuses the shared key alone, another call's agent and another kind of agent", async () => {
    for (const session of [undefined, token('room-2', 'transcription'), token('room-1', 'media')]) {
      expect((await transcriptionAgentController.inCallWorkspace('room-1', request, session)).status).toBe(403);
    }
    expect(answer).not.toHaveBeenCalled();
  });
});
