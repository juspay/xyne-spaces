import { sha256 } from '@noble/hashes/sha2';
import { utf8ToBytes } from '@noble/hashes/utils';
import type { ExtractorParams, VerifiedIdToken } from '@xyne/spec';
import { extractEmailAddress } from '../extract.js';

/** How far a token's times may be off this clock (seconds). */
const CLOCK_SKEW_SECS = 60;
/** RSA keys shorter than this are refused (bits). */
const MIN_RSA_BITS = 2048;
/** The DER prefix of a SHA-256 DigestInfo (RFC 8017, EMSA-PKCS1-v1_5). */
const SHA256_DIGEST_INFO = [0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20];

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** base64url (no padding) to bytes; null when it is not base64url. */
function base64UrlBytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    value = (value << 6) | B64URL.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function base64UrlJson(part: string): Record<string, unknown> | null {
  const bytes = base64UrlBytes(part);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/** Whether `signature` is an RSASSA-PKCS1-v1_5 SHA-256 signature of `message` by the RSA key (n, e). */
function rs256Verifies(message: Uint8Array, signature: Uint8Array, nBytes: Uint8Array, eBytes: Uint8Array): boolean {
  const n = bytesToBigInt(nBytes);
  const e = bytesToBigInt(eBytes);
  // e = 1 would make every signature its own message: only an odd exponent of at least 3 is an RSA key.
  if (e < 3n || e % 2n === 0n) return false;
  const k = nBytes.length - (nBytes[0] === 0 ? 1 : 0);
  if (k * 8 < MIN_RSA_BITS || signature.length !== k) return false;
  const s = bytesToBigInt(signature);
  if (s >= n) return false;
  let m = modPow(s, e, n);
  const em = new Uint8Array(k);
  for (let i = k - 1; i >= 0; i--) {
    em[i] = Number(m & 0xffn);
    m >>= 8n;
  }
  // 0x00 0x01 0xff…0xff 0x00 DigestInfo(SHA-256) digest
  const digest = sha256(message);
  const tail = [...SHA256_DIGEST_INFO, ...digest];
  const padLength = k - 3 - tail.length;
  if (padLength < 8 || em[0] !== 0x00 || em[1] !== 0x01 || em[2 + padLength] !== 0x00) return false;
  for (let i = 2; i < 2 + padLength; i++) if (em[i] !== 0xff) return false;
  let diff = 0;
  for (let i = 0; i < tail.length; i++) diff |= em[3 + padLength + i]! ^ tail[i]!;
  return diff === 0;
}

/** A short single-line profile value, or null. */
function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max && !/[\u0000-\u001f\u007f]/.test(text) ? text : null;
}

/**
 * An OpenID Connect ID token's identity, only when it checks out: RS256 signed by the key in `params.keys` its `kid`
 * names, `iss` in `params.issuers`, `aud` in `params.audience`, `exp` not past, `iat` not ahead (with a minute's
 * skew), and a `sub`. Null otherwise. Pure computation: the keys come with the request (`extractorParams`).
 */
export function verifyIdToken(raw: string, params: NonNullable<ExtractorParams['verifiedIdToken']>): VerifiedIdToken | null {
  const parts = raw.trim().split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = base64UrlJson(headerPart);
  const payload = base64UrlJson(payloadPart);
  const signature = base64UrlBytes(signaturePart);
  if (!header || !payload || !signature || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const jwk = params.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  const nBytes = typeof jwk?.n === 'string' ? base64UrlBytes(jwk.n) : null;
  const eBytes = typeof jwk?.e === 'string' ? base64UrlBytes(jwk.e) : null;
  if (!nBytes || !eBytes || !rs256Verifies(utf8ToBytes(`${headerPart}.${payloadPart}`), signature, nBytes, eBytes)) return null;

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (typeof payload.iss !== 'string' || !params.issuers.includes(payload.iss)) return null;
  if (!audiences.some((a) => typeof a === 'string' && params.audience.includes(a))) return null;
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECS < now) return null;
  if (typeof payload.iat === 'number' && payload.iat - CLOCK_SKEW_SECS > now) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) return null;

  const picture = shortText(payload.picture, 2048);
  return {
    sub: payload.sub,
    email: typeof payload.email === 'string' ? extractEmailAddress(payload.email) : null,
    emailVerified: payload.email_verified === true || payload.email_verified === 'true',
    name: shortText(payload.name, 200),
    picture: picture && /^https:\/\//.test(picture) ? picture : null,
  };
}
