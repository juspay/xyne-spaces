import { deriveLabeledKey, toBase64, transitKeyId } from './keyring.js';
import type { TransitKeyPair, TransitServerKeys } from './keyring.js';
import { getTransitPlatform } from './transit-platform.js';

/**
 * What the encryption service checks before it binds a transit key to a session (its
 * `transit_otp.rs`): a proof of possession with every registration, and the emailed code sealed
 * with the key being verified. Both are `ENC:v1|tk-<version>|base64(iv || ciphertext || tag)`
 * under HKDF(ECDH(this key, the server's current key), salt = clientPoint || serverPoint, info),
 * which only the holder of the private key can make; the backend relays them and cannot.
 */

const POP_INFO = 'transit-pop/v1';
const OTP_INFO = 'transit-otp/v1';
const IV_LENGTH = 12;

async function sealForServer(
  pair: TransitKeyPair,
  serverKeys: TransitServerKeys,
  info: string,
  plaintext: string,
): Promise<string> {
  const server = serverKeys.keys.find(k => k.version === serverKeys.current);
  if (!server) throw new Error('Current transit server key is missing');
  const key = await deriveLabeledKey(pair, server.publicKey, info);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const sealed = await getTransitPlatform().crypto.encrypt(key, iv, new TextEncoder().encode(plaintext));
  const combined = new Uint8Array(IV_LENGTH + sealed.byteLength);
  combined.set(iv, 0);
  combined.set(sealed, IV_LENGTH);
  return `ENC:v1|${transitKeyId(server.version)}|${toBase64(combined)}`;
}

/** The proof of possession sent with `POST /api/transit/register`; `popNonce` (server time) makes it expire. */
export function buildTransitKeyPop(pair: TransitKeyPair, serverKeys: TransitServerKeys, popNonce?: string): Promise<string> {
  return sealForServer(pair, serverKeys, POP_INFO, JSON.stringify({ publicKey: pair.publicKey, nonce: popNonce }));
}

/** The emailed code for `challengeId`, sealed so it approves only this key. */
export function sealTransitKeyCode(
  pair: TransitKeyPair,
  serverKeys: TransitServerKeys,
  challengeId: string,
  code: string,
): Promise<string> {
  return sealForServer(pair, serverKeys, OTP_INFO, JSON.stringify({ code, challengeId }));
}

/**
 * `AB12-CD34`: the first 4 bytes of sha256(base64 public key), as the encryption service computes
 * it for a challenge. Computed here from this device's own key and logged when it differs from the
 * challenge's: a key swapped on the way. Not shown to the user. `null` where the host has no SHA-256.
 */
export async function transitKeyFingerprint(publicKey: string): Promise<string | null> {
  const sha256 = getTransitPlatform().crypto.sha256;
  if (!sha256) return null;
  const hash = await sha256(new TextEncoder().encode(publicKey));
  const hex = Array.from(hash.slice(0, 4), b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}
