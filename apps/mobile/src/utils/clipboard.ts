import * as Clipboard from 'expo-clipboard';
import { Platform } from 'react-native';

/** Android 13 (API 33) and later confirm every copy with a chip of their own. */
const OS_CONFIRMS_COPY = Platform.OS === 'android' && Number(Platform.Version) >= 33;

/**
 * Copies `text`, then runs `confirm` (the app's "Copied" toast) unless the
 * OS already says so: two confirmations of one copy overlap.
 */
export const copyToClipboard = (text: string, confirm: () => void): void => {
  void Clipboard.setStringAsync(text);
  if (!OS_CONFIRMS_COPY) confirm();
};
