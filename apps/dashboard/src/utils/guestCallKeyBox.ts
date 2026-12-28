import {
  fromBase64,
  generateTransitKeyPair,
  indexedDbTransitKeyStore,
  toBase64,
} from '@xyne/shared';
import type { TransitKeyPair } from '@xyne/shared';

/**
 * The call key of a call keyed by the encryption service, for a lobby guest: the admitting
 * member's browser locks it to the guest's public key, so no server is handed it readable. The
 * backend relays that public key unverified: this does not stop a backend that swaps it.
 * P-256 ECDH -> HKDF-SHA256 -> AES-256-GCM, with the room name as AAD so a box can't be used for
 * another call. The guest's pair is a non-extractable key in the transit key store (IndexedDB),
 * kept per call so a page refresh or rejoin can still open the box.
 * A box holds the call key as it was at Admit: if a call's key is ever rotated, its guest boxes
 * must be made again.
 */
export type GuestCallKeyBox = { ephemeralPublicKey: string; nonce: string; ciphertext: string };

const encoder = new TextEncoder();
const BOX_INFO = encoder.encode('xyne-guest-call-key:v1');

/** The guest's pair for `roomName`. Store scopes are capped at 48 characters, so it is named by a hash. */
async function guestKeyPair(roomName: string): Promise<TransitKeyPair> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(roomName)));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return indexedDbTransitKeyStore.getOrCreate(`guest-call-${hex.slice(0, 32)}`);
}

async function boxKey(sharedSecret: ArrayBuffer, usage: KeyUsage): Promise<CryptoKey> {
  const hkdf = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: BOX_INFO },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/** The guest's public key for `roomName` (base64 raw), creating the key pair on first use. */
export async function guestCallPublicKey(roomName: string): Promise<string> {
  return (await guestKeyPair(roomName)).publicKey;
}

/** Admitting side: locks `callKey` to the guest's public key. */
export async function sealCallKeyForGuest(
  callKey: string,
  guestPublicKey: string,
  roomName: string,
): Promise<GuestCallKeyBox> {
  const ephemeral = await generateTransitKeyPair();
  const key = await boxKey(
    await ephemeral.deriveSharedSecret(fromBase64(guestPublicKey)),
    'encrypt',
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(roomName) },
    key,
    encoder.encode(callKey),
  );
  return {
    ephemeralPublicKey: ephemeral.publicKey,
    nonce: toBase64(nonce),
    ciphertext: toBase64(ciphertext),
  };
}

/** Guest side: opens the box with the guest's pair for `roomName`. */
export async function openGuestCallKeyBox(box: GuestCallKeyBox, roomName: string): Promise<string> {
  const pair = await guestKeyPair(roomName);
  const key = await boxKey(
    await pair.deriveSharedSecret(fromBase64(box.ephemeralPublicKey)),
    'decrypt',
  );
  const callKey = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(box.nonce), additionalData: encoder.encode(roomName) },
    key,
    fromBase64(box.ciphertext),
  );
  return new TextDecoder().decode(callKey);
}
