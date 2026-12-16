const findByExternalId = jest.fn();
const claimAgentDispatch = jest.fn();
const credentialsForAgent = jest.fn();
const credentialsForVoiceAgent = jest.fn();
const agentDispatchRole = jest.fn();
const sealKeyForAgent = jest.fn();
const sealCallStorageKey = jest.fn();
const mockConfig = { internal: { transcriptSealingEnabled: false }, meetBot: { chatAnswersEnabled: true } };
const updateCall = jest.fn();
const findHeadMessageByCallId = jest.fn();
const enqueue = jest.fn();
const redisSet = jest.fn();
const redisIncr = jest.fn();
const runLlmOnGatewayForAgent = jest.fn();
const findEarlierMeetBotCarriers = jest.fn();
const loadSealedTranscript = jest.fn();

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
jest.mock('@/services/redisService', () => ({
  redisService: { claimAgentDispatch, agentDispatchRole, set: redisSet, getClient: () => ({ incr: redisIncr, expire: jest.fn() }) },
}));
jest.mock('@/services/callAi/gatewayLlm', () => ({ isGatewayLlmEnabled: () => true, runLlmOnGatewayForAgent }));
jest.mock('@/services/callLlmRetry', () => ({
  newSealedTranscriptNonce: () => 'n0nce-n0nce-n0nce',
  sealedTranscriptPlaceholder: (t: { nonce: string }) => `{{xyne:transcript:${t.nonce}}}`,
  sealedEarlierTranscriptsPlaceholder: (t: { nonce: string }) => `{{xyne:earlier_transcripts:${t.nonce}}}`,
  resolveSummaryModel: () => 'fast-model',
}));
jest.mock('@/queues/warmUserRegistryQueue', () => ({ computeSttHintNames: jest.fn(), STT_HINT_NAMES_REDIS_KEY: 'k' }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { credentialsForAgent, credentialsForVoiceAgent, sealKeyForAgent, isUsableAgentPublicKey: () => true },
}));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn() }));
jest.mock('@/bypassAcl/meetBotServices', () => ({ findEarlierMeetBotCarriers }));
jest.mock('@/services/transcriptService', () => ({ transcriptService: { loadSealedTranscript } }));
jest.mock('./ticketController', () => ({ TicketController: jest.fn() }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ sealCallStorageKey }) }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', IN_PROGRESS: 'IN_PROGRESS', ENDED: 'ENDED' },
  CallType: { HEADLESS: 'HEADLESS' },
  CallOrigin: { MEET_BOT: 'MEET_BOT' },
  TicketStatusV2: {},
}));

import { forgetEarlierMeetings, transcriptionAgentController } from './transcriptionAgentController';

const session = (body: Record<string, unknown>) => transcriptionAgentController.callSessionAnswer('room-1', body);
const body = { publicKey: 'pk', dispatchId: 'd-1', transitKeyVersion: 2 };

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue({ externalId: 'room-1', workspaceId: 'ws-1', status: 'ACTIVE' });
  claimAgentDispatch.mockResolvedValue('claimed_by_caller');
  agentDispatchRole.mockResolvedValue('transcription');
  mockConfig.internal.transcriptSealingEnabled = false;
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
      body: { success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc', transcriptKey: relayed },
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
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: false, transcriptKey: relayed } });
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
    agentDispatchRole.mockResolvedValue('voice-agent');
    credentialsForVoiceAgent.mockResolvedValue({ encryptedKey: 'ENC:v1|tk-9|xyz' });
    const res = await session(body);
    expect(sealCallStorageKey).not.toHaveBeenCalled();
    expect(credentialsForAgent).not.toHaveBeenCalled();
    expect(credentialsForVoiceAgent).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 2);
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-9|xyz' } });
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

  it("queues a Meet bot's chat with its transcript, its count in the dedup", async () => {
    findByExternalId.mockResolvedValue({ id: 'c-1', externalId: 'room-1', callType: 'HEADLESS', callOrigin: 'MEET_BOT', metadata: {} });
    const meetChat = { path: 'transcriptions/room-1.chat.sealed', sealed: true, stats: { messageCount: 4 } };
    expect((await ready({ hasTranscript: true, sealed, meetChat })).status).toBe(200);
    expect(enqueue).toHaveBeenCalledWith(
      { callId: 'room-1', hasTranscript: true, meetChat: { messageCount: 4, sealed: true } },
      12,
    );
  });

  it("ignores a chat report for a call that isn't a Meet bot's, or an empty one", async () => {
    const meetChat = { sealed: true, stats: { messageCount: 4 } };
    await ready({ hasTranscript: true, sealed, meetChat });
    expect(enqueue).toHaveBeenLastCalledWith({ callId: 'room-1', hasTranscript: true }, 12);
    findByExternalId.mockResolvedValue({ id: 'c-1', externalId: 'room-1', callType: 'HEADLESS', callOrigin: 'MEET_BOT', metadata: {} });
    await ready({ hasTranscript: true, sealed, meetChat: { sealed: true, stats: { messageCount: 0 } } });
    expect(enqueue).toHaveBeenLastCalledWith({ callId: 'room-1', hasTranscript: true }, 12);
  });

  it('refuses a malformed chat report', async () => {
    findByExternalId.mockResolvedValue({ id: 'c-1', externalId: 'room-1', callType: 'HEADLESS', callOrigin: 'MEET_BOT', metadata: {} });
    expect((await ready({ hasTranscript: true, meetChat: { sealed: 'yes', stats: { messageCount: 4 } } })).status).toBe(400);
    expect((await ready({ hasTranscript: true, meetChat: { sealed: true, stats: { messageCount: -1 } } })).status).toBe(400);
  });

  it('refuses a notStored reason that is not a plain code', async () => {
    expect((await ready({ hasTranscript: false, notStored: { reason: 'x\nforged' } })).status).toBe(400);
  });
});

describe('POST /transcription-agent/:callId/meet-chat-answer', () => {
  const ask = Buffer.concat([Buffer.from('XEF1'), Buffer.alloc(40, 7)]).toString('base64');
  const answer = (b: Record<string, unknown>) => transcriptionAgentController.meetChatAnswer('room-1', b);
  const meetBotCall = { id: 'c-1', externalId: 'room-1', workspaceId: 'ws-1', callOrigin: 'MEET_BOT' };

  beforeEach(() => {
    mockConfig.meetBot.chatAnswersEnabled = true;
    findByExternalId.mockResolvedValue(meetBotCall);
    redisSet.mockResolvedValue(true);
    redisIncr.mockResolvedValue(1);
    runLlmOnGatewayForAgent.mockResolvedValue('XT1.c2VhbGVk');
    findEarlierMeetBotCarriers.mockResolvedValue([]);
    forgetEarlierMeetings();
  });

  it("relays the sealed ask to the gateway and the agent-sealed answer back, under the call's key", async () => {
    expect(await answer({ questionId: 'm-1', ask })).toEqual({ status: 200, body: { success: true, answer: 'XT1.c2VhbGVk' } });
    const task = runLlmOnGatewayForAgent.mock.calls[0][0];
    expect(task.transcript).toEqual({ callId: 'room-1', sealed: ask, nonce: 'n0nce-n0nce-n0nce' });
    expect(task.replyValue).toEqual({ purpose: 'meet-chat-answer' });
    expect(task.userPrompt).toBe('{{xyne:transcript:n0nce-n0nce-n0nce}}');
    expect(task.workspaceId).toBe('ws-1');
    expect(task.earlierTranscripts).toEqual([]);
  });

  it("relays up to 3 earlier meetings' sealed transcripts on the same Meet link, newest first, unopened", async () => {
    const earlier = (n: number, metadata: unknown = {}) => ({
      id: `c-e${n}`,
      externalId: `room-e${n}`,
      startedAt: new Date(Date.UTC(2026, 11, 10 - n, 10, 30)),
      metadata,
    });
    findEarlierMeetBotCarriers.mockResolvedValue([
      earlier(1),
      earlier(2, { unlinkedTranscript: { url: null, by: 'u-1', at: 'x' } }),
      earlier(3),
      earlier(4),
      earlier(5),
      earlier(6),
      earlier(7),
      earlier(8),
    ]);
    // The second's transcript was unlinked and the third has none; the rest are relayed as stored.
    loadSealedTranscript.mockImplementation(async (id: string) =>
      id === 'room-e3' ? null : { callId: id, sealed: `SEALED-${id}`, nonce: 'other', stats: {} },
    );
    expect((await answer({ questionId: 'm-1', ask })).status).toBe(200);
    const task = runLlmOnGatewayForAgent.mock.calls[0][0];
    expect(findEarlierMeetBotCarriers).toHaveBeenCalledWith(meetBotCall, 6);
    expect(task.earlierTranscripts.map((t: { callId: string }) => t.callId)).toEqual(['room-e1', 'room-e4', 'room-e5']);
    expect(loadSealedTranscript).not.toHaveBeenCalledWith('room-e2');
    // Loaded a batch at a time, only as many as are still missing: e1, e3, e4, then e5.
    expect(loadSealedTranscript.mock.calls.map(([id]) => id)).toEqual(['room-e1', 'room-e3', 'room-e4', 'room-e5']);
    expect(task.earlierTranscripts[0]).toEqual({ callId: 'room-e1', sealed: 'SEALED-room-e1', label: 'Meeting of Wed, 9 Dec 2026, 10:30 UTC' });
    expect(task.userPrompt).toBe(
      'Earlier meetings of this recurring meeting, newest first:\n{{xyne:earlier_transcripts:n0nce-n0nce-n0nce}}\n\n' +
        'This meeting:\n{{xyne:transcript:n0nce-n0nce-n0nce}}',
    );
  });

  it("finds a meeting's earlier meetings once, on its first question", async () => {
    findEarlierMeetBotCarriers.mockResolvedValue([{ id: 'c-e1', externalId: 'room-e1', startedAt: new Date(), metadata: {} }]);
    loadSealedTranscript.mockResolvedValue({ callId: 'room-e1', sealed: 'SEALED', nonce: 'other', stats: {} });
    await answer({ questionId: 'm-1', ask });
    await answer({ questionId: 'm-2', ask });
    expect(findEarlierMeetBotCarriers).toHaveBeenCalledTimes(1);
    expect(loadSealedTranscript).toHaveBeenCalledTimes(1);
    expect(runLlmOnGatewayForAgent.mock.calls[1][0].earlierTranscripts).toHaveLength(1);
  });

  it('still answers from this meeting when the earlier ones cannot be found, and looks again next time', async () => {
    findEarlierMeetBotCarriers.mockRejectedValue(new Error('db down'));
    expect((await answer({ questionId: 'm-1', ask })).status).toBe(200);
    const task = runLlmOnGatewayForAgent.mock.calls[0][0];
    expect(task.earlierTranscripts).toEqual([]);
    expect(task.userPrompt).toBe('{{xyne:transcript:n0nce-n0nce-n0nce}}');
    findEarlierMeetBotCarriers.mockResolvedValue([]);
    await answer({ questionId: 'm-2', ask });
    expect(findEarlierMeetBotCarriers).toHaveBeenCalledTimes(2);
  });

  it('is off unless MEET_CHAT_ANSWERS_ENABLED', async () => {
    mockConfig.meetBot.chatAnswersEnabled = false;
    expect((await answer({ questionId: 'm-1', ask })).status).toBe(403);
    expect(runLlmOnGatewayForAgent).not.toHaveBeenCalled();
  });

  it("answers only a Meet bot's call, and only a sealed ask", async () => {
    findByExternalId.mockResolvedValue({ ...meetBotCall, callOrigin: 'LIVE' });
    expect((await answer({ questionId: 'm-1', ask })).status).toBe(403);
    findByExternalId.mockResolvedValue(meetBotCall);
    expect((await answer({ questionId: 'm-1', ask: Buffer.from('what did we decide?').toString('base64') })).status).toBe(400);
    expect((await answer({ questionId: '', ask })).status).toBe(400);
    expect(runLlmOnGatewayForAgent).not.toHaveBeenCalled();
  });

  it('answers each question once, one at a time, and at most 30 per meeting', async () => {
    redisSet.mockResolvedValueOnce(false);
    expect((await answer({ questionId: 'm-1', ask })).status).toBe(409);
    redisSet.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await answer({ questionId: 'm-2', ask })).status).toBe(429);
    redisIncr.mockResolvedValue(31);
    expect((await answer({ questionId: 'm-3', ask })).status).toBe(429);
    expect(runLlmOnGatewayForAgent).not.toHaveBeenCalled();
  });

  it('answers 502 when the gateway fails, without the reason reaching the agent', async () => {
    runLlmOnGatewayForAgent.mockRejectedValue(new Error('gateway_response: LiteLLM answered 500'));
    expect(await answer({ questionId: 'm-1', ask })).toEqual({ status: 502, body: { success: false, error: 'answer_failed' } });
  });
});
