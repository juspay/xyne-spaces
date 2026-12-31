import { Platform } from 'react-native';

import { cacheMmkv, isSeparateNotificationStore } from './instances';

/**
 * Set when a sign-out could not reach everything it had to empty: the shared App Group store,
 * which is left alone while the app is in the background or headless (iOS ends an app holding
 * its lock as it suspends), or, on iPhone, the notification store when its key could not be read.
 * Kept in the app's own store, which a sign-out does not empty. The next import, with the app
 * open, deletes what is shared instead of bringing it in (importSharedCache.ts).
 */
const SHARED_CLEANUP_DUE_KEY = 'lotus-cache:shared-cleanup-due';

export function isSharedCleanupDue(): boolean {
  try {
    return cacheMmkv.getBoolean(SHARED_CLEANUP_DUE_KEY) === true;
  } catch {
    return false;
  }
}

export function clearSharedCleanupDue(): void {
  cacheMmkv.remove(SHARED_CLEANUP_DUE_KEY);
}

/** Whether this process opened the notification store the extension writes, where there is one. */
export function canReachNotificationStore(): boolean {
  return Platform.OS !== 'ios' || isSeparateNotificationStore;
}

/** Called by a sign-out: notes the cleanup when part of it could not be done now. */
export function noteSignOutSharedCleanup(sharedStoreReachable: boolean): void {
  if (sharedStoreReachable && canReachNotificationStore()) return;
  cacheMmkv.set(SHARED_CLEANUP_DUE_KEY, true);
}
