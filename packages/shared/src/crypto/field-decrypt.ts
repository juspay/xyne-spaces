import { Event } from '../logger/events.js';
import { getCryptoLogger } from './crypto-logger.js';
import { parseTransitKeyId, toBase64, type TransitKeyring } from './keyring.js';
import { getTransitPlatform } from './transit-platform.js';

const IV_LENGTH = 12;
const CIPHERTEXT_VERSION = 'v1';

export async function encryptField(
  plaintext: string,
  keyring: TransitKeyring,
  fieldName?: string,
  tableName?: string,
): Promise<string> {
  const logger = getCryptoLogger();
  try {
    const { key, keyId } = await keyring.current();
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const encoded = new TextEncoder().encode(plaintext);
    const encrypted = await getTransitPlatform().crypto.encrypt(key, iv, encoded);

    const combined = new Uint8Array(IV_LENGTH + encrypted.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(encrypted), IV_LENGTH);

    return `ENC:${CIPHERTEXT_VERSION}|${keyId}|${toBase64(combined)}`;
  } catch (error) {
    logger.error(Event.ENCRYPTION_FIELD_ENCRYPT, {
      message: `[encryptionlog] Field encryption failed${fieldName ? `: ${fieldName}` : ''}`,
      field: fieldName || 'unknown',
      table: tableName || 'unknown',
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function decryptField(encoded: string, keyring: TransitKeyring): Promise<string> {
  const parts = encoded.split('|');
  if (parts.length < 3) {
    throw new Error('Invalid encrypted field format');
  }
  const keyId = parts[1];
  if (parseTransitKeyId(keyId) === null) {
    throw new Error(`Field is not encrypted with a transit key: ${keyId}`);
  }

  const binary = atob(parts.slice(2).join('|'));
  const combined = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) combined[i] = binary.charCodeAt(i);
  if (combined.length < IV_LENGTH + 1) {
    throw new Error('Encrypted data too short');
  }

  const key = await keyring.forKeyId(keyId);
  const decrypted = await getTransitPlatform().crypto.decrypt(
    key,
    combined.slice(0, IV_LENGTH),
    combined.slice(IV_LENGTH),
  );
  return new TextDecoder().decode(decrypted);
}

/**
 * Ciphertext is self-describing (`ENC:` prefix + key id), so this predicate
 * alone decides what a read path decrypts; no config is consulted.
 */
export function isEncryptedField(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('ENC:');
}

/**
 * `ENC:v<n>|<keyId>|<base64>`, the base64 at least an empty AES-GCM ciphertext (IV + tag):
 * exactly what encryption writes. Text that merely starts with `ENC:` (a title such as
 * "ENC: plan") is not ciphertext. Use this wherever plain text and ciphertext can both appear
 * and mistaking one for the other has a cost (refusing a write, failing a read).
 */
const CIPHERTEXT_VALUE = /^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/;
/** Base64 length of IV (12) + AES-GCM tag (16): the shortest ciphertext, of an empty text. */
const MIN_CIPHERTEXT_BASE64_LENGTH = 40;

export function isCiphertextValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const data = CIPHERTEXT_VALUE.exec(value)?.[1];
  return data !== undefined && data.length >= MIN_CIPHERTEXT_BASE64_LENGTH;
}

/**
 * Plaintext marker of an encrypted JSON object or array (a jsonb value). Postgres text cannot
 * hold NUL, so no stored string starts with it.
 */
const JSON_PLAINTEXT_PREFIX = '\u0000json:';

/**
 * The text encryption takes for a field value: a non-empty string as it is, a JSON object or
 * array as marked JSON text. Null when there is nothing to encrypt.
 */
export function toEncryptablePlaintext(value: unknown): string | null {
  if (typeof value === 'string') return value.length > 0 && !isCiphertextValue(value) ? value : null;
  if (Array.isArray(value)) return JSON_PLAINTEXT_PREFIX + JSON.stringify(value);
  if (value === null || typeof value !== 'object') return null;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? JSON_PLAINTEXT_PREFIX + JSON.stringify(value) : null;
}

/** A decrypted plaintext as its field value: marked JSON text back to the object or array. */
export function fromDecryptedPlaintext(plaintext: string): unknown {
  return plaintext.startsWith(JSON_PLAINTEXT_PREFIX) ? JSON.parse(plaintext.slice(JSON_PLAINTEXT_PREFIX.length)) : plaintext;
}
