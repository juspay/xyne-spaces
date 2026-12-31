import * as SecureStore from 'expo-secure-store';

import { deleteKeys } from '@/src/services/localStorage';

/**
 * The iPhone's call push (VoIP) token, kept between launches so it can be registered at
 * sign-in. With it anyone can ring this phone through Apple, so it lives in the Keychain as
 * a this-device-only item, like the auth device id, never in ordinary storage, which backups
 * and device transfers carry.
 */
const VOIP_TOKEN_KEY = 'lotus_voip_token_v1';
const VOIP_TOKEN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
/** Where older builds kept it in the clear. PushKit hands the token over on every launch. */
const LEGACY_VOIP_TOKEN_KEY = '@lotus_voip_token';

export function readStoredVoipToken(): string | null {
  try {
    const stored = SecureStore.getItem(VOIP_TOKEN_KEY, VOIP_TOKEN_OPTIONS)?.trim();
    return stored ? stored : null;
  } catch {
    return null;
  }
}

export function storeVoipToken(voipToken: string): void {
  try {
    SecureStore.setItem(VOIP_TOKEN_KEY, voipToken, VOIP_TOKEN_OPTIONS);
  } catch {
    // Unreadable Keychain: the token still registers from memory this launch.
  }
  deleteKeys([LEGACY_VOIP_TOKEN_KEY]);
}
