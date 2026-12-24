import type { TransitKeyring } from './keyring.js';
import { unavailable } from './unavailable.js';

/** A canvas's content key, as non-extractable keys plus the keys derived from it. */
export interface CanvasContentKeys {
  canvasId: string;
  ctr: CryptoKey;
  gcm: CryptoKey;
  hmac: CryptoKey;
  offline: CryptoKey;
}

export async function openCanvasContentKeys(_opened: string, _canvasId: string): Promise<CanvasContentKeys> {
  return unavailable('openCanvasContentKeys');
}

export async function unwrapCanvasContentKey(
  _wrapped: string,
  _canvasId: string,
  _keyring: TransitKeyring,
): Promise<CanvasContentKeys> {
  return unavailable('unwrapCanvasContentKey');
}
