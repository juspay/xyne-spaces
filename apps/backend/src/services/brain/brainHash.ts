/**
 * The key everything a Brain hashes is hashed under (page ids, task ids, people): made from FORM_FIELD_TEXT_HASH_KEY, but not that key.
 * Custom fields use it as it is and their hashes reach the browser, so with one key for both, a field's value could be chosen to
 * learn a page's id or a person's key. HKDF gives another key, which no custom field's hash tells anything about.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import { config } from '@/config/env';

let key: Buffer | undefined;

/** Hex HMAC-SHA256 of `text` under the Brain's key. */
export function brainHash(text: string): string {
  key ??= Buffer.from(hkdfSync('sha256', Buffer.from(config.formFieldTextHashKey, 'hex'), 'xyne-brain', 'ids/v1', 32));
  return createHmac('sha256', key).update(text).digest('hex');
}
