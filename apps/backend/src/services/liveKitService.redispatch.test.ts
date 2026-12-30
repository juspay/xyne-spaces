const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('@/utils/logger', () => ({ logger: mockLogger }));
jest.mock('@/services/redisService', () => ({ redisService: {} }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/services/superpositionClient', () => ({ superpositionClient: {} }));
jest.mock('./livekitGateway', () => ({ createLiveKitClient: () => ({}), mergeRoomMetadataSealed: jest.fn() }));
jest.mock('@xyne/shared', () => ({
  CallStatus: {},
  DEFAULT_HOST_CONTROLS: {},
  normalizeHostControls: (controls: unknown) => controls,
  isVoiceAgentIdentity: (identity: string) => identity.startsWith('agent-voice-'),
  isXyneColleagueIdentity: (identity: string) => identity.startsWith('agent-voice-xyne-colleague-'),
}));

import { livekitService } from './liveKitService';

describe('redispatch watch', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stops after its last round, even when every check misreads the agent as missing', async () => {
    const check = jest.spyOn(livekitService, 'redispatchTranscriptionAgentIfMissing').mockResolvedValue('dispatched');

    await livekitService.ensureTranscriptionAgent('room-1', 'xyne-transcriber', { reason: 'test' });
    for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(11 * 60 * 1000);

    // The immediate attempt, then 5 watch rounds; nothing after.
    expect(check).toHaveBeenCalledTimes(6);
    expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('agent_redispatch_gave_up | attempts=5'));
  });
});

describe('a second call agent (the keyless Xyne Colleague)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("is watched beside the transcriber, and the call ending stops both", async () => {
    const check = jest.spyOn(livekitService, 'redispatchTranscriptionAgentIfMissing').mockResolvedValue('dispatched');

    await livekitService.ensureTranscriptionAgent('room-2', 'xyne-transcriber', { reason: 'test' });
    await livekitService.ensureTranscriptionAgent('room-2', 'xyne-voice-colleague', { reason: 'test' }, 'colleague');
    await jest.advanceTimersByTimeAsync(45 * 1000);
    const kinds = check.mock.calls.map((call) => call[3] ?? 'transcription');
    // Each kind's immediate attempt and its own first watch round: one does not block the other.
    expect(kinds.filter((k) => k === 'transcription')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'colleague')).toHaveLength(2);

    livekitService.cancelRedispatchWatch('room-2');
    const before = check.mock.calls.length;
    await jest.advanceTimersByTimeAsync(11 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(before);
  });

  it("counts only its own kind's agents as present", async () => {
    const jobs = (agentName: string, identity: string) => ({ agentName, state: { jobs: [{ state: { participantIdentity: identity, workerId: 'w' } }] } });
    (livekitService as unknown as { agentDispatch: unknown }).agentDispatch = {
      listDispatch: async () => [
        jobs('xyne-transcriber', 'agent-AJ_1'),
        jobs('xyne-voice-colleague', 'agent-voice-xyne-colleague-AJ_2'),
        // The Python Xyne Colleague, under the same agent name: a voice agent, but not this one.
        jobs('xyne-voice-colleague', 'agent-voice-colleague-AJ_3'),
      ],
    };
    const present = async (agentName: string, kind: 'transcription' | 'colleague') =>
      [...(await (livekitService as unknown as { roomAgentDispatches: (r: string, a: string, k: string) => Promise<{ identities: Set<string> }> }).roomAgentDispatches('room-3', agentName, kind)).identities];

    expect(await present('xyne-transcriber', 'transcription')).toEqual(['agent-AJ_1']);
    expect(await present('xyne-voice-colleague', 'colleague')).toEqual(['agent-voice-xyne-colleague-AJ_2']);
  });

  it('pins its own fields on the call, never the transcriber\'s', () => {
    expect(livekitService.dispatchMetadata('colleague', 'xyne-voice-colleague', 'AD_1')).toEqual({
      colleagueAgentName: 'xyne-voice-colleague',
      colleagueDispatchId: 'AD_1',
      colleagueDispatchStatus: 'dispatched',
    });
    expect(livekitService.dispatchMetadata('transcription', 'xyne-transcriber', null)).toEqual({ agentName: 'xyne-transcriber', dispatchStatus: 'failed' });
    const metadata = { agentName: 'xyne-transcriber', colleagueAgentName: 'xyne-voice-colleague' };
    expect(livekitService.pinnedAgentName('transcription', metadata)).toBe('xyne-transcriber');
    expect(livekitService.pinnedAgentName('colleague', metadata)).toBe('xyne-voice-colleague');
    expect(livekitService.pinnedAgentName('colleague', { agentName: 'xyne-transcriber' })).toBeUndefined();
  });
});
