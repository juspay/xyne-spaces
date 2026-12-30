// The stored value of a scanned column, exactly as it sits in the database: storage ciphertext
// (`ENC:v1|<dekId>|…`) in an encrypted workspace, plain text otherwise. The DLP worker carries
// ciphertext to the encryption service and never logs it; a plain value is not scanned.
import { createHash } from 'crypto';
import { isCiphertextValue, isTransitCiphertextValue } from '@xyne/shared';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import type { ValueMode } from './types';

/** A sealed column is read as a box; this is the one place the DLP code opens it. */
export function storedText(value: string | UnreadableString | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value instanceof UnreadableString ? openForEncryptionService(value) : value;
}

/** Decided per value, not per table: configuration can change and old rows keep their form. */
export function modeOf(stored: string): ValueMode {
  if (isTransitCiphertextValue(stored)) {
    throw new Error('unexpected transit ciphertext at rest');
  }
  return isCiphertextValue(stored) ? 'dek' : 'raw';
}

/**
 * Hash of a stored value, to tell whether a column changed since its last scan: hex SHA-256.
 * No key is needed: DLP scans stored ciphertext only, and a hash of ciphertext says nothing
 * about the text. A value that is stored plain is not scanned, and its hash is never stored.
 */
export function stateHash(stored: string): string {
  return createHash('sha256').update(stored, 'utf8').digest('hex');
}
