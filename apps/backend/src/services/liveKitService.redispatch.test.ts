const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('@/utils/logger', () => ({ logger: mockLogger }));
jest.mock('@/services/redisService', () => ({ redisService: {} }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/services/superpositionClient', () => ({ superpositionClient: {} }));
jest.mock('./livekitGateway', () => ({ createLiveKitClient: () => ({}), livekitThroughGateway: () => false, mergeRoomMetadataSealed: jest.fn() }));
jest.mock('@xyne/shared', () => ({ CallStatus: {}, DEFAULT_HOST_CONTROLS: {}, normalizeHostControls: (controls: unknown) => controls }));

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
