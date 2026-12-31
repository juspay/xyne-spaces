import type { TransitServerKeys } from '@xyne/shared';
import type { EncryptionBootstrapCache, EncryptionBootstrapSnapshot } from '@xyne/shared/hooks';
import { lotusStorage } from '../localStorage';

/**
 * The last encryption setup, so the app can open without a network (see the shared
 * EncryptionBootstrapCache). One snapshot, for the last user and workspace: an offline start
 * opens that workspace, and a start in any other scope finds none. Nothing in it is secret.
 */
const SNAPSHOT_KEY = 'transit-bootstrap:v1';
/**
 * The server's public transit keys on their own, the same for every workspace, for work that runs
 * without the app's setup: the iOS notification extension (TransitPreview.swift) and savedKeyring.
 */
const SERVER_KEYS_KEY = 'transit-server-keys:v1';

type StoredSnapshot = { scopeKey: string; snapshot: EncryptionBootstrapSnapshot };

function isStoredSnapshot(value: unknown): value is StoredSnapshot {
  if (!value || typeof value !== 'object') return false;
  const stored = value as Partial<StoredSnapshot>;
  return (
    typeof stored.scopeKey === 'string' &&
    typeof stored.snapshot === 'object' &&
    stored.snapshot !== null &&
    typeof stored.snapshot.config === 'object' &&
    stored.snapshot.config !== null
  );
}

export const transitBootstrapCache: EncryptionBootstrapCache = {
  load(scopeKey) {
    try {
      const raw = lotusStorage.getString(SNAPSHOT_KEY);
      if (!raw) return null;
      const stored: unknown = JSON.parse(raw);
      return isStoredSnapshot(stored) && stored.scopeKey === scopeKey ? stored.snapshot : null;
    } catch {
      return null;
    }
  },
  save(scopeKey, snapshot) {
    try {
      lotusStorage.set(SNAPSHOT_KEY, JSON.stringify({ scopeKey, snapshot }));
      if (snapshot.serverKeys) {
        lotusStorage.set(SERVER_KEYS_KEY, JSON.stringify(snapshot.serverKeys));
      } else {
        lotusStorage.remove(SERVER_KEYS_KEY);
      }
    } catch {
      // Without it the next offline start fails, as it would have anyway.
    }
  },
  clear(scopeKey) {
    try {
      const raw = lotusStorage.getString(SNAPSHOT_KEY);
      const stored: unknown = raw ? JSON.parse(raw) : null;
      if (isStoredSnapshot(stored) && stored.scopeKey === scopeKey)
        lotusStorage.remove(SNAPSHOT_KEY);
    } catch {
      // A snapshot that cannot be read cannot be loaded either.
    }
  },
};

/**
 * The saved setup when it is for `workspaceId`, for work without the app's setup (a reply sent
 * from a push while the app is closed). The scope key is the shared hook's
 * `JSON.stringify([workspaceId, userId])`. Null when none is saved for that workspace.
 */
export function loadTransitSnapshotForWorkspace(
  workspaceId: string,
): EncryptionBootstrapSnapshot | null {
  try {
    const raw = lotusStorage.getString(SNAPSHOT_KEY);
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isStoredSnapshot(stored)) return null;
    const scope: unknown = JSON.parse(stored.scopeKey);
    return Array.isArray(scope) && scope[0] === workspaceId ? stored.snapshot : null;
  } catch {
    return null;
  }
}

/** Null when signed out or when encryption is off. */
export function loadTransitServerKeys(): TransitServerKeys | null {
  const raw = lotusStorage.getString(SERVER_KEYS_KEY);
  return raw ? (JSON.parse(raw) as TransitServerKeys) : null;
}

/**
 * On sign-out, so the next user never starts from this one's setup, and on sign-in, so a new
 * session never starts from one saved for an earlier session.
 */
export function clearTransitBootstrapSnapshot(): void {
  try {
    lotusStorage.remove(SNAPSHOT_KEY);
    lotusStorage.remove(SERVER_KEYS_KEY);
  } catch {
    // The scope check still keeps another user from using it.
  }
}
