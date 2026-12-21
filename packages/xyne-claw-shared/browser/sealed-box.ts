/**
 * One-shot encryption to a P-256 public key: what transit (data plane → this browser), the
 * typed-key intake and a chat turn's task (this browser → data plane) all use. The data plane's half is
 * src/plane/sealed_box.rs in claw-encryption; the two must agree byte for byte (test vectors in
 * device.test.ts and sealed_box.rs).
 *
 *   sender     a fresh ephemeral P-256 key; ECDH with the recipient's point
 *   key        HKDF-SHA256(shared secret, salt = ephemeral point ‖ recipient point, info) → AES-256-GCM
 *   box        iv ‖ ciphertext ‖ tag, with the caller's AAD
 *
 * `info` names the use (`claw-stream/v1`, `claw-open/v1`, `claw-credential/v1`, `claw-task/v1`),
 * so a box made for one can never be opened as another.
 */
import { enc, type Bytes } from "./util";

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;

async function derive(secret: ArrayBuffer, salt: Bytes, info: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const hkdf = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const raw = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, hkdf, 256);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);
}

/** The sender's side: an AES key for `recipient` (an uncompressed point), and the ephemeral point that goes with the box. */
export async function sealingKey(recipient: Bytes, info: string): Promise<{ epk: Bytes; key: CryptoKey }> {
  const eph = (await crypto.subtle.generateKey(P256, true, ["deriveBits"])) as CryptoKeyPair;
  const epk = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const peer = await crypto.subtle.importKey("raw", recipient, P256, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, eph.privateKey, 256);
  return { epk, key: await derive(secret, new Uint8Array([...epk, ...recipient]), info, "encrypt") };
}

/** The recipient's side: the AES key for a box made with ephemeral point `epk`; `ownPoint` is the recipient's public point. */
export async function openingKey(privateKey: CryptoKey, ownPoint: Bytes, epk: Bytes, info: string): Promise<CryptoKey> {
  const peer = await crypto.subtle.importKey("raw", epk, P256, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256);
  return derive(secret, new Uint8Array([...epk, ...ownPoint]), info, "decrypt");
}

/** AES-GCM with a random IV: `iv ‖ ciphertext ‖ tag`. */
export async function aesSeal(key: CryptoKey, aad: string, plain: Bytes): Promise<Bytes> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, plain));
  return new Uint8Array([...iv, ...ct]);
}

/** The inverse of aesSeal; throws when the key, AAD or box is wrong. */
export async function aesOpen(key: CryptoKey, aad: string, sealed: Bytes): Promise<Bytes> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: enc.encode(aad) }, key, sealed.slice(12));
  return new Uint8Array(plain);
}
