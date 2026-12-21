// The stored value of a scanned column, exactly as it sits in the database: storage ciphertext
// (`ENC:v1|<dekId>|…`) in an encrypted workspace, plain text otherwise. The DLP worker carries it
// to the encryption service (DEK mode) or to the DLP service (RAW mode); it never logs it.
import { createHmac } from 'crypto';
import { isCiphertextValue, isTransitCiphertextValue } from '@xyne/shared';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import { config } from '@/config/env';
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
 * Keyed hash of a stored value: hex(HMAC-SHA256(FORM_FIELD_TEXT_HASH_KEY, "dlp-state" 0x00 v)).
 * Keyed because a plain hash of a short RAW value (a phone number in a form field) could be
 * reversed by trying every number.
 */
export function stateHash(stored: string): string {
  return createHmac('sha256', Buffer.from(config.formFieldTextHashKey, 'hex')).update('dlp-state').update(Buffer.from([0])).update(stored, 'utf8').digest('hex');
}
