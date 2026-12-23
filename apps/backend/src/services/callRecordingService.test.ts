const callRecording = { enabled: false, retentionDays: 0 };
const startActive = jest.fn();
const startRoomCompositeEgress = jest.fn();

jest.mock('@/config/env', () => ({ config: { callRecording, gcs: {}, fileStorage: { provider: 'gcs' } } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() } }));
jest.mock('livekit-server-sdk', () => ({ EgressClient: class {} }));
jest.mock('@/services/livekitGateway', () => ({ createLiveKitClient: () => ({ startRoomCompositeEgress }) }));
jest.mock('@/database/repositories', () => ({ repositories: { callRecordings: { startActive } } }));
jest.mock('@/services/callEncryptionService', () => ({ callEncryptionService: {} }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: jest.fn() }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeSafe: jest.fn() }));
jest.mock('@/services/recordingSegmentCrypto', () => ({}));
jest.mock('@/middleware/decryptionMiddleware', () => ({ sanitizeForLog: jest.fn() }));
jest.mock('@/services/storage', () => ({ getStorageService: jest.fn() }));
jest.mock('@/bypassAcl/callServices', () => ({ uploadStitchedRecording: jest.fn() }));
jest.mock('@/services/liveKitService', () => ({ livekitService: {} }));
jest.mock('@/utils/ffmpeg', () => ({}));
jest.mock('@/bots/unified/services/unified-bot-user-service.js', () => ({ unifiedBotUserService: {} }), { virtual: true });
jest.mock('@/utils/callTypeUtils', () => ({ isRecording: jest.fn() }));
jest.mock('@xyne/spec', () => ({ joinTextTemplate: {} }));
jest.mock('@xyne/shared', () => ({
  MessageType: {},
  AttachmentEntityType: {},
  RecordingType: { AUDIO_ONLY: 'AUDIO_ONLY', AUDIO_SCREEN: 'AUDIO_SCREEN', AUDIO_VIDEO: 'AUDIO_VIDEO' },
}));

import { callRecordingService } from './callRecordingService';

const start = () =>
  callRecordingService.startRecording({
    call: { id: 'call-1', externalId: 'room-1' } as never,
    recordingType: 'AUDIO_SCREEN' as never,
    startedBy: 'user-1',
  });

describe('callRecordingService.startRecording', () => {
  afterEach(() => {
    callRecording.enabled = false;
    jest.clearAllMocks();
  });

  it('records nothing while CALL_RECORDING_ENABLED is off: no row, no egress', async () => {
    await expect(start()).resolves.toBeNull();
    expect(startActive).not.toHaveBeenCalled();
    expect(startRoomCompositeEgress).not.toHaveBeenCalled();
  });

  it('starts one once it is on', async () => {
    callRecording.enabled = true;
    startActive.mockResolvedValue({ recording: { id: 'rec-1' }, created: false });
    await expect(start()).resolves.toEqual({ recording: { id: 'rec-1' }, alreadyActive: true });
    expect(startActive).toHaveBeenCalledTimes(1);
  });
});
