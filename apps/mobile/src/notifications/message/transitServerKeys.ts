import type { TransitServerKeys } from '@xyne/shared';
import { lotusStorage } from '../../storage/mmkv';

/** The server's public transit keys (public), saved for pushes handled while the app is closed. */
const SERVER_KEYS_STORAGE_KEY = '@lotus_transit_server_keys';

export function saveTransitServerKeys(keys: TransitServerKeys): void {
  lotusStorage.set(SERVER_KEYS_STORAGE_KEY, JSON.stringify(keys));
}

export function savedTransitServerKeys(): TransitServerKeys | null {
  const json = lotusStorage.getString(SERVER_KEYS_STORAGE_KEY);
  if (!json) return null;
  try {
    return JSON.parse(json) as TransitServerKeys;
  } catch {
    return null;
  }
}
