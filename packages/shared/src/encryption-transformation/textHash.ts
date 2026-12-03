import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { normalizeTextForHash } from '../utils/formEntityValueColumns.js';

let textHashKey: Uint8Array | null = null;

/**
 * Sets the key for textHash. A server calls it once at startup with FORM_FIELD_TEXT_HASH_KEY;
 * the browser never does, so it can't compute a textHash. Changing the key means recomputing
 * every stored textHash.
 */
export function setTextHashKey(hexKey: string): void {
  textHashKey = hexToBytes(hexKey);
}

/** textHash of a STRING custom-field value: hex HMAC-SHA256 of the lowercased, trimmed text. */
export function textHash(text: string): string {
  if (!textHashKey) throw new Error('textHash needs setTextHashKey() at startup');
  return bytesToHex(hmac(sha256, textHashKey, utf8ToBytes(normalizeTextForHash(text))));
}
