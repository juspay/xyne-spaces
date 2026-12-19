import type { TransitKeyPair, TransitServerKeys } from './keyring.js';
import { unavailable } from './unavailable.js';

export async function buildTransitKeyPop(
  _pair: TransitKeyPair,
  _serverKeys: TransitServerKeys,
  _popNonce?: string,
): Promise<string> {
  return unavailable('buildTransitKeyPop');
}

export async function sealTransitKeyCode(
  _pair: TransitKeyPair,
  _serverKeys: TransitServerKeys,
  _challengeId: string,
  _code: string,
): Promise<string> {
  return unavailable('sealTransitKeyCode');
}

/** No fingerprint without client encryption. */
export async function transitKeyFingerprint(_publicKey: string): Promise<string | null> {
  return null;
}
