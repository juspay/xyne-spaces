import { parseTransitKeyId, type TransitKeyring } from './keyring.js';
import { unavailable } from './unavailable.js';

export async function encryptField(
  _plaintext: string,
  _keyring: TransitKeyring,
  _fieldName?: string,
  _tableName?: string,
): Promise<string> {
  return unavailable('encryptField');
}

export async function decryptField(_encoded: string, _keyring: TransitKeyring): Promise<string> {
  return unavailable('decryptField');
}

/** Ciphertext is self-describing (`ENC:` prefix + key id). */
export function isEncryptedField(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('ENC:');
}

/**
 * `ENC:v<n>|<keyId>|<base64>`. Text that merely starts with `ENC:` (a title such as
 * "ENC: plan") is not ciphertext.
 */
const CIPHERTEXT_VALUE = /^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/;
const MIN_CIPHERTEXT_BASE64_LENGTH = 40;

export function isCiphertextValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const data = CIPHERTEXT_VALUE.exec(value)?.[1];
  return data !== undefined && data.length >= MIN_CIPHERTEXT_BASE64_LENGTH;
}

/** Ciphertext under a transit key (`ENC:v1|tk-<n>|…`). */
export function isTransitCiphertextValue(value: unknown): value is string {
  return isCiphertextValue(value) && parseTransitKeyId(value.split('|')[1] ?? '') !== null;
}
