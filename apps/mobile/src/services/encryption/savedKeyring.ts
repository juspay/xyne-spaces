import { fetchTransitServerKeys, TransitKeyring } from '@xyne/shared';
import { loadTransitServerKeys } from './bootstrapCache';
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
