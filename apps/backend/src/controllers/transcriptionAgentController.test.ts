const findByExternalId = jest.fn();
const claimAgentDispatch = jest.fn();
const openTranscriptionSession = jest.fn();
const openColleagueSession = jest.fn();
const agentDispatchRole = jest.fn();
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
jest.mock('@/services/redisService', () => ({ redisService: { claimAgentDispatch, agentDispatchRole } }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { isServiceKeyedForJoin, isUsableAgentPublicKey: () => true },
}));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn(), findCallInItsWorkspace: jest.fn() }));
jest.mock('./ticketController', () => ({ TicketController: jest.fn() }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ openTranscriptionSession, openColleagueSession }) }));
jest.mock('@/services/xyneColleagueVoice', () => ({ colleagueVoicePrompt: async () => 'Be brief.' }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', IN_PROGRESS: 'IN_PROGRESS', ENDED: 'ENDED' },
  CallType: { HEADLESS: 'HEADLESS' },
  TicketStatusV2: {},
  isVoiceAgentIdentity: (identity: string) => identity.startsWith('agent-voice-'),
}));

import { internalApi } from '@xyne/spec';
import { answerTranscriptionAgentInCallWorkspace } from '@/bypassAcl/workspace/transcriptionAgent';
import { findCallInItsWorkspace } from '@/bypassAcl/callServices';
import { isAgentSessionFor, signAgentSession } from '@/services/agentSessionToken';
import { transcriptionAgentController } from './transcriptionAgentController';

const session = (body: Record<string, unknown>) => transcriptionAgentController.callSessionAnswer('room-1', body);
const ask = { publicKey: 'pk', dispatchId: 'd-1' };

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue({ externalId: 'room-1', workspaceId: 'ws-1', status: 'ACTIVE' });
  claimAgentDispatch.mockResolvedValue('claimed_by_caller');
  agentDispatchRole.mockResolvedValue('transcription');
  mockConfig.internal.transcriptSealingEnabled = true;
});

describe('POST /transcription-agent/:callId/session', () => {
  const split = { mediaKey: 'ENC:v1|tk-4|m', sttTarget: 'ENC:v1|tk-4|s', grant: '4.g' };
  beforeEach(() => {
    isServiceKeyedForJoin.mockResolvedValue(true);
    openTranscriptionSession.mockResolvedValue(split);
  });

  it('relays what the other services open, with a token for this call and no key of the agent', async () => {
    const res = await session(ask);
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: true, sessionToken: expect.any(String), ...split } });
    expect(isAgentSessionFor(res.body.sessionToken, 'room-1')).toBe(true);
    // The route sends what its contract lets through.
    expect(internalApi.transcriptionAgent.session.response.parse(res.body)).toEqual(res.body);
    expect(openTranscriptionSession).toHaveBeenCalledWith({ workspaceId: 'ws-1', callId: 'room-1', proxyClient: { role: 'egress', version: 3 } });
    // Checked against the call named in the URL.
    expect(claimAgentDispatch).toHaveBeenCalledWith('d-1', 'room-1', 'pk', 3600);
  });

  it('opens nothing for a dispatch the caller did not claim, or that was never made for this call', async () => {
    for (const claim of ['claimed', 'unknown']) {
      claimAgentDispatch.mockResolvedValue(claim);
      const res = await session(ask);
      expect(res.status).toBe(403);
      expect(res.body).not.toHaveProperty('sessionToken');
    }
    expect(openTranscriptionSession).not.toHaveBeenCalled();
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
});

describe('POST /transcription-agent/:callId/session for the keyless Xyne Colleague', () => {
  const sealed = { callKeyForMedia: 'ENC:v1|tk-4|m', colleagueGrant: '4.g', gatewayTicket: '4.t', mediaVoiceKey: '4.k' };
  const colleague = { ...ask, identity: 'agent-voice-colleague-j1' };
  beforeEach(() => {
    agentDispatchRole.mockResolvedValue('colleague');
    isServiceKeyedForJoin.mockResolvedValue(true);
    openColleagueSession.mockResolvedValue(sealed);
  });

  it('relays what the other services open, with no key of its own and no session token', async () => {
    const res = await session(colleague);
    // No token: the transcriber's routes would take it, and the colleague calls none of them.
    expect(res).toEqual({ status: 200, body: { success: true, encrypted: true, ...sealed } });
    expect(internalApi.transcriptionAgent.session.response.parse(res.body)).toEqual(res.body);
    // The answer is one kind or the other, whole.
    const { response } = internalApi.transcriptionAgent.session;
    expect(response.safeParse({ ...res.body, mediaKey: 'm' }).success).toBe(false);
    expect(response.safeParse({ success: true, encrypted: true, sessionToken: 't', sttTarget: 's', grant: 'g' }).success).toBe(false);
    expect(openColleagueSession).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      callId: 'room-1',
      identity: 'agent-voice-colleague-j1',
      prompt: 'Be brief.',
      proxyClient: { role: 'egress', version: 3 },
    });
    expect(openTranscriptionSession).not.toHaveBeenCalled();
  });

  it('is decided by the dispatch, never by the caller', async () => {
    agentDispatchRole.mockResolvedValue('transcription');
    openTranscriptionSession.mockResolvedValue({ mediaKey: 'm', sttTarget: 's', grant: 'g' });
    await session(colleague);
    expect(openColleagueSession).not.toHaveBeenCalled();
  });

  it("needs the colleague's identity and a call the encryption service keys", async () => {
    expect((await session(ask)).status).toBe(400);
    expect((await session({ ...colleague, identity: 'u1' })).status).toBe(400);
    isServiceKeyedForJoin.mockResolvedValue(false);
    expect((await session(colleague)).status).toBe(409);
    expect(openColleagueSession).not.toHaveBeenCalled();
  });

  it('can be retried while the encryption service is down', async () => {
    openColleagueSession.mockRejectedValue(new Error('down'));
    expect((await session(colleague)).status).toBe(503);
  });
});

describe('requests after /session', () => {
  const request = { kind: 'transcriptReady', callId: 'room-1', body: {} } as const;
  const answer = jest.mocked(answerTranscriptionAgentInCallWorkspace);
  const token = (callId: string) => signAgentSession({ callId, dispatchId: 'd-1' });

  beforeEach(() => {
    answer.mockResolvedValue({ status: 200, body: { success: true } });
    jest.mocked(findCallInItsWorkspace).mockResolvedValue({ externalId: 'room-1' } as never);
  });

  it("answers the call's own agent", async () => {
    expect((await transcriptionAgentController.inCallWorkspace('room-1', request, token('room-1'))).status).toBe(200);
  });

  it("refuses the shared key alone, and another call's agent", async () => {
    for (const agentSession of [undefined, token('room-2')]) {
      expect((await transcriptionAgentController.inCallWorkspace('room-1', request, agentSession)).status).toBe(403);
    }
    expect(answer).not.toHaveBeenCalled();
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
