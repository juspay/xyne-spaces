import { reloadAppAsync } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { createMMKV, type Mode } from 'react-native-mmkv';
import { v4 as uuidv4 } from 'uuid';

import { copyMmkvValue } from './copyValue';

/** App Group / multi-process store. Keep this tiny — iOS SIGKILLs (0xdead10cc) if we hold its locks while suspending. */
export const HANDOFF_MMKV_ID = 'lotus-startup';

/** Process-local store. Not visible to the NSE; no App Group file locks. */
export const CACHE_MMKV_ID = 'lotus-cache';

/** Process-local and not encrypted, for what is not private. */
export const DIAG_MMKV_ID = 'lotus-diag';

export const diagMmkv = createMMKV({ id: DIAG_MMKV_ID });

const USER_CACHE_KEY = '@lotus_user_cache';

const STORE_KEY = 'lotus_cache_key_v1';
/** Background work after a restart reads the stores too, so the key is there from the first unlock. */
const STORE_KEY_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const encryptedIdOf = (id: string): string => `${id}-encrypted`;

/** Where the stores are: on iOS in the App Group, where MMKV's own exists and delete do not look. */
const STORE_DIRECTORY =
  Object.values(Paths.appleSharedContainers)[0] ?? new Directory(Paths.document, 'mmkv');

const isStored = (id: string): boolean => new File(STORE_DIRECTORY, id).exists;

/** Safe for a store that is open, unlike MMKV's own delete, which crashes on its next use. */
function deleteStore(id: string): void {
  for (const name of [id, `${id}.crc`]) {
    const file = new File(STORE_DIRECTORY, name);
    if (file.exists) file.delete();
  }
}

/** 32 characters, the length AES-256 takes. */
const newKey = (): string => uuidv4().replaceAll('-', '');

/** Null when it cannot be read now, which does not mean it is lost. */
function readStoreKey(): string | null {
  try {
    const saved = SecureStore.getItem(STORE_KEY, STORE_KEY_OPTIONS);
    if (saved) return saved;
    // Written with a key that is gone, or on another phone and restored here.
    deleteStore(encryptedIdOf(CACHE_MMKV_ID));
    deleteStore(encryptedIdOf(HANDOFF_MMKV_ID));
    const key = newKey();
    SecureStore.setItem(STORE_KEY, key, STORE_KEY_OPTIONS);
    return key;
  } catch {
    return null;
  }
}

const storeKey = readStoreKey();

if (!storeKey) {
  // Such as an iPhone that a push started before its first unlock. Start again once the key can be
  // read, but not during a call.
  const timer = setInterval(async () => {
    try {
      if (!SecureStore.getItem(STORE_KEY, STORE_KEY_OPTIONS)) return;
      const { callKitService } = await import('@/src/services/CallKitService');
      if (callKitService.getActiveCallUUID() || callKitService.getRingingCalls().length) return;
      clearInterval(timer);
      await reloadAppAsync();
    } catch {
      // Still locked: look again in a second.
    }
  }, 1_000);
}

/** Opens a store encrypted, and moves in what older versions kept in a plain one. */
function openEncrypted(plainId: string, mode: Mode): ReturnType<typeof createMMKV> {
  const id = storeKey ? encryptedIdOf(plainId) : `${plainId}-temporary`;
  if (!storeKey) {
    // Run on an empty store and leave the real one for the next start.
    try {
      deleteStore(id);
    } catch {
      // Such as a phone that is still locked.
    }
  }
  const store = createMMKV({
    id,
    mode,
    encryptionKey: storeKey ?? newKey(),
    encryptionType: 'AES-256',
  });
  if (!storeKey || !isStored(plainId)) return store;

  const plain = createMMKV({ id: plainId, mode });
  try {
    const keys = plain.getAllKeys();
    // What an unfinished copy left may have been deleted since. With no keys it is not old data: a
    // memory warning makes MMKV create the deleted file again, empty.
    if (keys.length) store.clearAll();
    // Not importAllFrom: into an encrypted store it keeps pointers to the other file, and crashes.
    for (const key of keys) copyMmkvValue(plain, store, key);
    deleteStore(plainId);
    return store;
  } catch {
    // The disk is full: stay on the plain one, and copy all of it again on the next start.
    return plain;
  }
}

export const cacheMmkv = openEncrypted(CACHE_MMKV_ID, 'single-process');
/** The iPhone's notification extension opens this file too, and has no key for it. */
export const handoffMmkv =
  Platform.OS === 'ios'
    ? createMMKV({ id: HANDOFF_MMKV_ID, mode: 'multi-process' })
    : openEncrypted(HANDOFF_MMKV_ID, 'multi-process');

// Older versions kept the profile where the iPhone's extension can read it. Moved here and not by
// importSharedMmkvCache, which waits for the app to be open.
try {
  if (storeKey && handoffMmkv.contains(USER_CACHE_KEY)) {
    copyMmkvValue(handoffMmkv, cacheMmkv, USER_CACHE_KEY);
    handoffMmkv.remove(USER_CACHE_KEY);
  }
} catch {
  // The disk is full: on the next start.
}
