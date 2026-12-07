/**
 * Transit encryption of a field value by its kind (see enc-contracts/unreadable-kind.ts): the
 * value is encoded by its kind's codec, then encrypted; decryption reads the kind back from the
 * plaintext.
 */

import { decodePlaintext, encodePlaintext, type JsonValue, type Plaintext } from '../enc-contracts/unreadable-kind.js';
import { decryptField, encryptField } from './field-decrypt.js';
import type { TransitKeyring } from './keyring.js';

/** Transit-encrypts a field value of a known kind for the server. */
export function encryptFieldValue(field: Plaintext, keyring: TransitKeyring, fieldName?: string): Promise<string> {
  return encryptField(encodePlaintext(field.kind, field.value), keyring, fieldName);
}

/** Decrypts transit ciphertext to the value its field holds, of the kind the plaintext names. */
export async function decryptFieldValue(ciphertext: string, keyring: TransitKeyring): Promise<JsonValue> {
  return decodePlaintext(await decryptField(ciphertext, keyring)).value;
}
