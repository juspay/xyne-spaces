/**
 * useDictation keeps the voice on the phone when it can, and asks once before sending it to the
 * phone's speech service when it can't. The recogniser, prompts and storage are stand-ins; each
 * test loads the hook fresh for its platform.
 */
import { act, renderHook } from '@testing-library/react-native';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Alert, Platform, type AlertButton } from 'react-native';

type Handler = (event: Record<string, unknown>) => void;

const mockHandlers = new Map<string, Handler>();
const mockStored = new Map<string, boolean>();
const mockSpeech = {
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  supportsOnDeviceRecognition: jest.fn(() => true),
  start: jest.fn(),
  stop: jest.fn(),
  abort: jest.fn(),
  setAudioSessionActiveIOS: jest.fn(),
  androidTriggerOfflineModelDownload: jest.fn(async (_options: { locale: string }) => ({
    status: 'download_scheduled',
  })),
};

jest.mock('expo-speech-recognition', () => ({
  // Read on use: the hook is imported before this file's constants exist.
  get ExpoSpeechRecognitionModule() {
    return mockSpeech;
  },
  useSpeechRecognitionEvent: (name: string, handler: Handler) => mockHandlers.set(name, handler),
}));
jest.mock('@/src/services/CallRuntimeNativeService', () => ({
  callRuntimeNativeService: { getActiveCall: () => null },
}));
jest.mock('@/src/services/localStorage', () => ({
  getBoolean: (key: string) => mockStored.get(key) ?? null,
  setBoolean: (key: string, value: boolean) => void mockStored.set(key, value),
}));
jest.mock('@/src/utils/toast', () => ({ showMessageToast: jest.fn() }));

import { useDictation } from '@/src/features/xyne-ai/hooks/useDictation';

const alertSpy = jest.spyOn(Alert, 'alert');

function setPlatform(os: 'ios' | 'android', version: number): void {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
}

function renderDictation() {
  return renderHook(() => useDictation('', () => undefined));
}

/** Presses a button of the last alert, by its text. */
function press(text: string): void {
  const buttons = (alertSpy.mock.calls.at(-1)?.[2] ?? []) as AlertButton[];
  const button = buttons.find(b => b.text === text);
  expect(button).toBeDefined();
  button?.onPress?.();
}

beforeEach(() => {
  mockHandlers.clear();
  mockStored.clear();
  Object.values(mockSpeech).forEach(fn => fn.mockClear());
  mockSpeech.supportsOnDeviceRecognition.mockReturnValue(true);
  alertSpy.mockReset();
  setPlatform('android', 36);
});

describe('dictation keeps the voice on the phone', () => {
  it('turns speech into text on a phone that can, without asking', async () => {
    const { result } = renderDictation();
    await act(() => result.current.start());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockSpeech.start).toHaveBeenCalledWith(
      expect.objectContaining({ requiresOnDeviceRecognition: true, lang: 'en-US' }),
    );
  });

  it('asks before sending the voice away, and starts nothing on Cancel', async () => {
    mockSpeech.supportsOnDeviceRecognition.mockReturnValue(false);
    const { result } = renderDictation();

    let started!: Promise<void>;
    act(() => {
      started = result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Send your voice to be turned into text?',
      expect.stringContaining("your phone's speech service"),
      expect.any(Array),
      expect.any(Object),
    );
    await act(async () => {
      press('Cancel');
      await started;
    });

    expect(mockSpeech.start).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(mockStored.size).toBe(0);
  });

  it('sends it once agreed, and remembers the yes', async () => {
    mockSpeech.supportsOnDeviceRecognition.mockReturnValue(false);
    setPlatform('ios', 18);
    const { result } = renderDictation();

    let started!: Promise<void>;
    act(() => {
      started = result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(alertSpy.mock.calls[0]?.[1]).toMatch(/sent to Apple/);
    await act(async () => {
      press('Continue');
      await started;
    });
    expect(mockSpeech.start).toHaveBeenCalledWith(
      expect.objectContaining({ requiresOnDeviceRecognition: false }),
    );

    // Next time: no question.
    await act(() => mockHandlers.get('end')?.({}));
    alertSpy.mockClear();
    await act(() => result.current.start());
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockSpeech.start).toHaveBeenCalledTimes(2);
  });

  it('treats Android below 13 as sending the voice away', async () => {
    setPlatform('android', 32);
    const { result } = renderDictation();
    act(() => {
      void result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(mockSpeech.start).not.toHaveBeenCalled();
  });

  it('offers the speech pack when an Android phone has not downloaded it', async () => {
    const { result } = renderDictation();
    await act(() => result.current.start());

    act(() => mockHandlers.get('error')?.({ error: 'language-not-supported' }));
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Download the speech pack?');
    await act(async () => {
      press('Download');
      await Promise.resolve();
    });
    expect(mockSpeech.androidTriggerOfflineModelDownload).toHaveBeenCalledWith({ locale: 'en-US' });
  });
});
