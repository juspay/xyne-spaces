/**
 * A recording the server sends no key for is not end-to-end encrypted: the member is asked
 * first, and nothing is switched on (audio session, room, microphone) until they agree.
 * The room, audio and native modules are faked.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

type AlertButton = { text: string; onPress?: () => void };
const mockAlert = jest.fn<(title: string, message: string, buttons: AlertButton[]) => void>();
const mockStartAudio = jest.fn<() => Promise<void>>();
const mockConnect = jest.fn<() => Promise<void>>();
const mockStart = jest.fn<() => Promise<unknown>>();

jest.mock('react-native', () => ({
  Alert: { alert: (t: string, m: string, b: AlertButton[]) => mockAlert(t, m, b) },
  AppState: { addEventListener: () => ({ remove: () => undefined }), currentState: 'active' },
  Platform: { OS: 'android' },
}));
jest.mock('livekit-client', () => ({
  RoomEvent: { DataReceived: 'dataReceived' },
  Room: class {
    localParticipant = { setMicrophoneEnabled: async () => undefined };
    connect = (): Promise<void> => mockConnect();
    disconnect = async (): Promise<void> => undefined;
    on(): void {}
    off(): void {}
  },
}));
jest.mock('@livekit/react-native', () => ({
  AudioSession: {
    startAudioSession: () => mockStartAudio(),
    stopAudioSession: async () => undefined,
  },
}));
jest.mock('@/src/services/LiveKitBootstrap', () => ({ ensureLiveKitGlobals: () => undefined }));
jest.mock('@/src/services/recordingService', () => ({
  recordingService: {
    startRecording: () => mockStart(),
    updateRecordingTitle: async () => undefined,
  },
}));
jest.mock('@/src/utils/callEncryption', () => ({
  applyRoomEncryption: async () => undefined,
  attachRoomEncryption: () => undefined,
  createRoomEncryptionOptions: () => ({}),
}));
jest.mock('@/src/services/VoIPForegroundServiceModule', () => ({
  voipForegroundServiceModule: {
    startRecording: async () => undefined,
    stop: async () => undefined,
  },
}));
jest.mock('@/src/services/CallRuntimeNativeService', () => ({
  callRuntimeNativeService: new Proxy({}, { get: () => () => false }),
}));
jest.mock('@/src/services/RecordingWidgetModule', () => ({
  recordingWidgetModule: new Proxy({}, { get: () => async () => undefined }),
}));
jest.mock('@/src/services/LiveActivityModule', () => ({
  liveActivityModule: new Proxy({}, { get: () => async () => undefined }),
}));
jest.mock('@/src/utils/logger', () => ({
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  Event: new Proxy({}, { get: (_t, key) => String(key) }),
}));
jest.mock('@/src/utils/recordingUtils', () => ({ generateRecordingTitle: () => 'Recording' }));

import { getRecordingState, sendRecordingAction } from '@/src/stores/recordingStore';

const session = (encryption: unknown) => ({
  id: 'c1',
  externalId: 'c1',
  token: 't',
  serverUrl: 'wss://lk',
  channelId: 'ch',
  startTime: 1,
  encryption,
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const answer = (text: string): void => {
  const buttons = mockAlert.mock.calls.at(-1)?.[2] ?? [];
  buttons.find(b => b.text === text)?.onPress?.();
};

beforeEach(() => {
  sendRecordingAction({ type: 'reset' });
  mockAlert.mockReset();
  mockStartAudio.mockReset();
  mockStartAudio.mockResolvedValue(undefined);
  mockConnect.mockReset();
  mockConnect.mockResolvedValue(undefined);
  mockStart.mockReset();
});

describe('recording without a key', () => {
  it('asks first, and switches nothing on while the member decides', async () => {
    mockStart.mockResolvedValue(session(null));
    sendRecordingAction({ type: 'startRecording' });
    await flush();
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockAlert.mock.calls[0]?.[0]).toBe('Record without encryption?');
    expect(mockStartAudio).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
    expect(getRecordingState().status).toBe('starting');
  });

  it('goes back to idle, with nothing started, when the member says no', async () => {
    mockStart.mockResolvedValue(session(null));
    sendRecordingAction({ type: 'startRecording' });
    await flush();
    answer('Cancel');
    await flush();
    expect(mockStartAudio).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
    expect(getRecordingState().status).toBe('idle');
    expect(getRecordingState().error).toBeNull();
  });

  it('records, marked as not encrypted, when the member agrees', async () => {
    mockStart.mockResolvedValue(session(null));
    sendRecordingAction({ type: 'startRecording' });
    await flush();
    answer('Record anyway');
    await flush();
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(getRecordingState().status).toBe('recording');
    expect(getRecordingState().unencrypted).toBe(true);
  });

  it('does not ask when the recording has its key', async () => {
    mockStart.mockResolvedValue(session({ key: 'k' }));
    sendRecordingAction({ type: 'startRecording' });
    await flush();
    expect(mockAlert).not.toHaveBeenCalled();
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });
});
