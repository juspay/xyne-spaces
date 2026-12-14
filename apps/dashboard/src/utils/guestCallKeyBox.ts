/**
 * The call key of a call keyed by the encryption service, for a lobby guest: the host's browser
 * locks it to the guest's public key, so no server sees it readable. P-256 ECDH -> HKDF-SHA256 ->
 * AES-256-GCM, with the room name as AAD so a box can't be used for another call. The guest's
 * private key stays in this browser (localStorage, per call), so a page refresh can still open the box.
 */
export type GuestCallKeyBox = { ephemeralPublicKey: string; nonce: string; ciphertext: string };

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const BOX_INFO = new TextEncoder().encode('xyne-guest-call-key:v1');
const storageKey = (roomName: string): string => `xyne_guest_call_key:${roomName}`;

const toBase64 = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value), char => char.charCodeAt(0));

const importPublicKey = (publicKey: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', fromBase64(publicKey), ECDH, false, []);

async function boxKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256,
  );
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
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
  const stored = localStorage.getItem(storageKey(roomName));
  if (stored) return (JSON.parse(stored) as { publicKey: string }).publicKey;
  const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const publicKey = toBase64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateKey = await crypto.subtle.exportKey('jwk', pair.privateKey);
  localStorage.setItem(storageKey(roomName), JSON.stringify({ publicKey, privateKey }));
  return publicKey;
}

/** Host side: locks `callKey` to the guest's public key. */
export async function sealCallKeyForGuest(
  callKey: string,
  guestPublicKey: string,
  roomName: string,
): Promise<GuestCallKeyBox> {
  const ephemeral = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const key = await boxKey(ephemeral.privateKey, await importPublicKey(guestPublicKey), 'encrypt');
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(roomName) },
    key,
    new TextEncoder().encode(callKey),
  );
  return {
    ephemeralPublicKey: toBase64(await crypto.subtle.exportKey('raw', ephemeral.publicKey)),
    nonce: toBase64(nonce),
    ciphertext: toBase64(ciphertext),
  };
}

/** Guest side: opens the box with the private key guestCallPublicKey kept. */
export async function openGuestCallKeyBox(box: GuestCallKeyBox, roomName: string): Promise<string> {
  const stored = localStorage.getItem(storageKey(roomName));
  if (!stored) throw new Error('Guest call key pair missing');
  const { privateKey: jwk } = JSON.parse(stored) as { privateKey: JsonWebKey };
  const privateKey = await crypto.subtle.importKey('jwk', jwk, ECDH, false, ['deriveBits']);
  const key = await boxKey(privateKey, await importPublicKey(box.ephemeralPublicKey), 'decrypt');
  const callKey = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromBase64(box.nonce),
      additionalData: new TextEncoder().encode(roomName),
    },
    key,
    fromBase64(box.ciphertext),
  );
  return new TextDecoder().decode(callKey);
}
