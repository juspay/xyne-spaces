/**
 * Where dictated speech is turned into text. On the phone when it can be, so the voice never leaves
 * it; otherwise the phone's speech service (Apple's, or Google's or the maker's on Android) gets
 * the recording, and only after the person has agreed to that once.
 */

export type DictationPlatform = 'ios' | 'android' | 'other';

export interface DictationDevice {
  platform: DictationPlatform;
  /** Android's API level; unused elsewhere. */
  androidApiLevel: number;
  /** What the recogniser reports (supportsOnDeviceRecognition). */
  supportsOnDevice: boolean;
}

/** Android 13: the first with a recogniser that runs only on the phone. Below it, offline is a hint. */
const ANDROID_ON_DEVICE_API_LEVEL = 33;

/**
 * Whether the voice can be kept on the phone. It must be checked, not just asked for: on iPhone the
 * recogniser silently uses Apple's servers when it can't, and older Android only prefers offline.
 */
export function canDictateOnDevice(device: DictationDevice): boolean {
  if (!device.supportsOnDevice) return false;
  if (device.platform === 'ios') return true;
  if (device.platform === 'android') return device.androidApiLevel >= ANDROID_ON_DEVICE_API_LEVEL;
  return false;
}

export const SERVER_DICTATION_TITLE = 'Send your voice to be turned into text?';

export function serverDictationMessage(platform: DictationPlatform): string {
  const service = platform === 'ios' ? 'Apple' : "your phone's speech service (such as Google)";
  return (
    "This phone can't turn speech into text by itself, so what you say will be sent to " +
    `${service} to be turned into text.`
  );
}

/** A device setting, kept once the person agreed, so they are asked only once. */
export const SERVER_DICTATION_CONSENT_KEY = '@lotus_dictation_server_consent';

/** The language dictation listens for, and whose offline speech pack Android may need. */
export const DICTATION_LOCALE = 'en-US';
