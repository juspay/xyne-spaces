const findByExternalId = jest.fn();
const claimAgentDispatch = jest.fn();
const credentialsForAgent = jest.fn();
const sealKeyForAgent = jest.fn();
const transcriptStorageKeyForAgent = jest.fn();
const findHeadMessageByCallId = jest.fn();
const storedTranscriptReport = jest.fn();
const processCallWithSummary = jest.fn();
const processTranscript = jest.fn();
class MockAgentTranscriptKeyRequiredError extends Error {}

jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId }, messages: { findHeadMessageByCallId } } }));
jest.mock('@/database/tenant/context', () => ({ runWithContext: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/utils/channelDefaultBoard', () => ({ resolveChannelDefaultBoard: jest.fn() }));
jest.mock('@/services/transcriptService', () => ({
  transcriptService: { storedTranscriptReport, processCallWithSummary },
  transcriptObjectPath: (callId: string, identified = false) => `transcriptions/${callId}${identified ? '_identified' : ''}.txt`,
}));
jest.mock('@/services/noteTakerTranscriptService', () => ({ noteTakerTranscriptService: { processTranscript } }));
jest.mock('@/services/redisService', () => ({ redisService: { claimAgentDispatch } }));
jest.mock('@/queues/warmUserRegistryQueue', () => ({ computeSttHintNames: jest.fn(), STT_HINT_NAMES_REDIS_KEY: 'k' }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { credentialsForAgent, sealKeyForAgent, transcriptStorageKeyForAgent, isUsableAgentPublicKey: () => true },
  AgentTranscriptKeyRequiredError: MockAgentTranscriptKeyRequiredError,
}));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn() }));
jest.mock('./ticketController', () => ({ TicketController: jest.fn() }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', IN_PROGRESS: 'IN_PROGRESS', ENDED: 'ENDED' },
  CallType: { HEADLESS: 'HEADLESS' },
  TicketStatusV2: {},
}));

import type { Request, Response } from 'express';
import { transcriptionAgentController } from './transcriptionAgentController';

const session = async (body: Record<string, unknown>) => {
  const res = { set: jest.fn(), status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  await transcriptionAgentController.callSession({ params: { callId: 'room-1' }, body } as unknown as Request, res as unknown as Response);
  return res;
};
const body = { publicKey: 'pk', dispatchId: 'd-1', transitKeyVersion: 2, transcriptEncryption: true };

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue({ externalId: 'room-1', workspaceId: 'ws-1', status: 'ACTIVE' });
  claimAgentDispatch.mockResolvedValue('claimed_by_caller');
  transcriptStorageKeyForAgent.mockResolvedValue(undefined);
});

describe('POST /transcriptionAgent/:callId/session', () => {
  it('relays a service-issued key as the service encrypted it, sealing nothing', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    const res = await session(body);
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 2);
    expect(res.json).toHaveBeenCalledWith({ success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(sealKeyForAgent).not.toHaveBeenCalled();
  });

  it("seals a derived key to the job's one-time key", async () => {
    credentialsForAgent.mockResolvedValue({ key: 'derived' });
    sealKeyForAgent.mockReturnValue({ nonce: 'n', ciphertext: 'c' });
    const res = await session({ publicKey: 'pk', dispatchId: 'd-1' });
    expect(credentialsForAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), undefined);
    expect(sealKeyForAgent).toHaveBeenCalledWith('room-1', 'derived', 'pk');
    expect(res.json).toHaveBeenCalledWith({ success: true, encrypted: true, sealedKey: { nonce: 'n', ciphertext: 'c' } });
  });

  it('fetches no key for a dispatch the caller did not claim', async () => {
    claimAgentDispatch.mockResolvedValue('claimed');
    const res = await session(body);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(credentialsForAgent).not.toHaveBeenCalled();
    expect(transcriptStorageKeyForAgent).not.toHaveBeenCalled();
  });

  it('adds the transcript storage key for the agent version it named', async () => {
    const storageKey = { wrappedKey: 'ENC:v1|sk|w', grant: 'g', keyVersion: 3 };
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    transcriptStorageKeyForAgent.mockResolvedValue(storageKey);
    const res = await session(body);
    expect(transcriptStorageKeyForAgent).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'room-1' }), 2);
    expect(res.json).toHaveBeenCalledWith({ success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc', storageKey });
  });

  it('adds the transcript storage key to an unencrypted call too', async () => {
    const storageKey = { wrappedKey: 'w', grant: 'g', keyVersion: 3 };
    credentialsForAgent.mockResolvedValue(undefined);
    transcriptStorageKeyForAgent.mockResolvedValue(storageKey);
    const res = await session(body);
    expect(res.json).toHaveBeenCalledWith({ success: true, encrypted: false, storageKey });
  });

  it('fails the session when the storage key cannot be issued, so nothing is written in clear', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    transcriptStorageKeyForAgent.mockRejectedValue(new Error('service down'));
    const res = await session(body);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('asks for no transcript key for an agent that cannot seal one', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    await session({ publicKey: 'pk', dispatchId: 'd-1', transitKeyVersion: 2 });
    expect(transcriptStorageKeyForAgent).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('refuses with 403 transcript_key_required, which the agent does not retry', async () => {
    credentialsForAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-1|abc' });
    transcriptStorageKeyForAgent.mockRejectedValue(new MockAgentTranscriptKeyRequiredError());
    const res = await session(body);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'transcript_key_required' }));
  });

  it('rejects a transit key version that is not a positive integer', async () => {
    const res = await session({ ...body, transitKeyVersion: 0 });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(credentialsForAgent).not.toHaveBeenCalled();
  });
});

describe('POST /transcription-agent/:callId/transcript-ready', () => {
  const ready = async (bodyIn: Record<string, unknown>) => {
    const res = { status: jest.fn(), json: jest.fn(), headersSent: false };
    res.status.mockReturnValue(res);
    await transcriptionAgentController.transcriptReady({ params: { callId: 'room-1' }, body: bodyIn } as unknown as Request, res as unknown as Response);
    return res;
  };
  const object = { path: 'transcriptions/room-1.txt', entryCount: 12, encrypted: true, durationSeconds: 60, participantCount: 2 };
  const stored = { transcript: object };

  beforeEach(() => {
    findByExternalId.mockResolvedValue({ externalId: 'room-1', callType: 'AUDIO' });
    findHeadMessageByCallId.mockResolvedValue({ messageId: 'm-1' });
    storedTranscriptReport.mockResolvedValue(stored);
    processCallWithSummary.mockResolvedValue(undefined);
  });

  it('accepts with 202 before processing, using what the stored object says', async () => {
    let finish!: () => void;
    processCallWithSummary.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const res = await ready({ hasTranscript: true, transcript: object });
    expect(res.status).toHaveBeenCalledWith(202);
    expect(processCallWithSummary).toHaveBeenCalledWith('room-1', 'm-1', stored);
    finish();
  });

  it("refuses a path that is not this call's object", async () => {
    const res = await ready({ hasTranscript: true, transcript: { ...object, path: 'transcriptions/other.txt' } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(storedTranscriptReport).not.toHaveBeenCalled();
    expect(processCallWithSummary).not.toHaveBeenCalled();
  });

  it('passes no transcript when the agent stored none', async () => {
    storedTranscriptReport.mockResolvedValue(null);
    const res = await ready({ hasTranscript: false });
    expect(res.status).toHaveBeenCalledWith(202);
    expect(storedTranscriptReport).not.toHaveBeenCalled();
    expect(processCallWithSummary).toHaveBeenCalledWith('room-1', 'm-1', null);
  });

  it('routes a note-taker recording to its own pipeline', async () => {
    const call = { externalId: 'room-1', callType: 'HEADLESS' };
    findByExternalId.mockResolvedValue(call);
    processTranscript.mockResolvedValue(undefined);
    const res = await ready({ hasTranscript: true, transcript: object });
    expect(res.status).toHaveBeenCalledWith(202);
    expect(processTranscript).toHaveBeenCalledWith(call, stored);
    expect(findHeadMessageByCallId).not.toHaveBeenCalled();
  });

  it('a failure after accepting is logged, not answered', async () => {
    processCallWithSummary.mockRejectedValue(new Error('llm down'));
    const res = await ready({ hasTranscript: true, transcript: object });
    await new Promise((resolve) => setImmediate(resolve));
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(202);
  });
});
