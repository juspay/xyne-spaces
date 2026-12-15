/**
 *
 * Human explanation of this file :
 *
 * decodeSegment   -> base64url text to bytes, refusing any odd spelling
 * parseJsonObject -> strict UTF-8 bytes to a JSON object, or nothing
 * lookupKey       -> finds the P-256 public key for a token's key id
 * isName / isKid / isTimestamp / hasExactlyKeys -> the small field rules every signed token here uses
 *
 * Why this is required : two kinds of signed token live in this folder (the repo list on a
 * sandbox's claim, token.ts, and the build note on a builder Job, build-note.ts). Both are read
 * from places an attacker may write to, so both must be strict in exactly the same way. These
 * helpers are that one strict reading, written once.
 *
 * Not exported from index.ts: nothing outside this folder should build on these.
 */
import { createPublicKey, type KeyObject } from "node:crypto";
import { TextDecoder } from "node:util";

export const MAX_NAME_LENGTH = 253;
export const MAX_KID_LENGTH = 256;
/** An ES256 signature is r || s, 32 bytes each. */
export const SIGNATURE_BYTES = 64;

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const b64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

export function isP256(key: KeyObject): boolean {
  return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasExactlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH && !CONTROL_RE.test(value);
}

export function isKid(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KID_LENGTH;
}

export function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Strict base64url: the alphabet only, no padding, and no other spelling of the same bytes. */
export function decodeSegment(segment: string | undefined): Buffer | null {
  // only the base64url alphabet, no padding
  if (segment === undefined || !B64URL_RE.test(segment)) return null;
  const bytes = Buffer.from(segment, "base64url");
  // re-encode and compare: refuses a second spelling of the same bytes
  return bytes.toString("base64url") === segment ? bytes : null;
}

export function parseJsonObject(bytes: Buffer): Record<string, unknown> | null {
  try {
    // strict UTF-8 (refuses broken bytes), then JSON; only an object counts
    const value: unknown = JSON.parse(utf8.decode(bytes));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** kid → public key PEM ("-----BEGIN PUBLIC KEY-----", P-256). */
export type PublicKeySet = Readonly<Record<string, string>> | ReadonlyMap<string, string>;

const publicKeyCache = new Map<string, KeyObject | null>();

/** Only a P-256 public key in a "PUBLIC KEY" PEM. A private key PEM is refused: a verifier must not hold one. */
function p256PublicKey(pem: string): KeyObject | null {
  const cached = publicKeyCache.get(pem);
  if (cached !== undefined) return cached;
  let key: KeyObject | null = null;
  // only a public key: a verifier must never hold a private key
  if (/^\s*-----BEGIN PUBLIC KEY-----/.test(pem)) {
    try {
      const parsed = createPublicKey(pem);
      if (parsed.type === "public" && isP256(parsed)) key = parsed;
    } catch {
      key = null;
    }
  }
  if (publicKeyCache.size >= 64) publicKeyCache.clear();
  publicKeyCache.set(pem, key);
  return key;
}

export function lookupKey(keys: PublicKeySet, kid: string): KeyObject | null {
  let pem: unknown;
  // the key set may be a Map or a plain object of key id -> public key PEM
  if (keys instanceof Map) {
    pem = (keys as ReadonlyMap<string, unknown>).get(kid);
  } else if (isRecord(keys) && Object.prototype.hasOwnProperty.call(keys, kid)) {
    pem = keys[kid];
  }
  return typeof pem === "string" ? p256PublicKey(pem) : null;
}
