import {
  fetchTransitServerKeys,
  restoreClientManifest,
  setClientManifestKeyring,
  TransitKeyring,
} from '@xyne/shared';
import {
  isEncryptionTurnedOff,
  loadTransitServerKeys,
  loadTransitSnapshotForWorkspace,
} from './bootstrapCache';
import { transitKeyStore } from './transitKeyStores';
import { installMobileTransitPlatform } from './transitPlatform';

/**
 * A workspace's keyring from what the last setup saved, for work that cannot use the active one: a
 * push handled while the app is closed, or one from a workspace that is not open. It registers
 * nothing with the server. Null when signed out or when encryption is off.
 */
export async function savedKeyring(workspaceId: string): Promise<TransitKeyring | null> {
  const serverKeys = loadTransitServerKeys();
  if (!serverKeys) return null;
  installMobileTransitPlatform();
  const pair = await transitKeyStore.getOrCreate(workspaceId);
  return new TransitKeyring(pair, serverKeys, fetchTransitServerKeys);
}

/**
 * How to send a request body from a workspace's saved setup, for a request made while the app's
 * own setup is not running (a reply sent from a push while the app is closed):
 * - `off`: the saved setup says API client encryption is off, so the body goes as written;
 * - a keyring: on, with the saved manifest restored for it, so the body is encrypted by its rule;
 * - null: no saved setup this device can use (none for the workspace, or for another key pair), or
 *   one that turns encryption off and the member has not agreed, so the body must not be sent.
 * It registers nothing with the server: the key the setup registered for this session is used.
 */
export async function savedApiEncryption(
  workspaceId: string,
): Promise<TransitKeyring | 'off' | null> {
  const snapshot = loadTransitSnapshotForWorkspace(workspaceId);
  if (!snapshot) return null;
  if (isEncryptionTurnedOff(workspaceId, snapshot.config)) return null;
  if (!snapshot.config.apiClientEncryptionEnabled) return 'off';
  if (!snapshot.serverKeys || !snapshot.publicKey) return null;
  installMobileTransitPlatform();
  const pair = await transitKeyStore.getOrCreate(workspaceId);
  if (pair.publicKey !== snapshot.publicKey) return null;
  const keyring = new TransitKeyring(pair, snapshot.serverKeys, fetchTransitServerKeys);
  setClientManifestKeyring(keyring);
  // No saved manifest: the API client fetches it, and sends nothing it could not encrypt.
  if (snapshot.manifestRaw) await restoreClientManifest(snapshot.manifestRaw);
  return keyring;
}
