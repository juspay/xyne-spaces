/**
 * Names, page names and task text reach the backend already hashed, under a key only the transformer has (BRAIN_HASH_KEY,
 * @xyne/transform utils/brain/ids.ts). What it stores is hashed once more here, with the Brain's owner in it, so one person's
 * ids say nothing about another's Brain.
 *
 * The key everything a Brain hashes is hashed under (page ids, task ids, people): made from FORM_FIELD_TEXT_HASH_KEY, but not that key.
 * Custom fields use it as it is and their hashes reach the browser, so with one key for both, a field's value could be chosen to
 * learn a page's id or a person's key. HKDF gives another key, which no custom field's hash tells anything about.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import { setBrainHashKey as setReadersKey } from '@xyne/brain-core';
import { setBrainHashKey } from '@xyne/transform';
import { config } from '@/config/env';

const derivedKey = (info: string): Buffer => Buffer.from(hkdfSync('sha256', Buffer.from(config.formFieldTextHashKey, 'hex'), 'xyne-brain', info, 32));

let key: Buffer | undefined;

/** Hex HMAC-SHA256 of `text` under the Brain's key. */
export function brainHash(text: string): string {
  key ??= derivedKey('ids/v1');
  return createHmac('sha256', key).update(text).digest('hex');
}

/** With encryption off the backend reads Brain files and names itself, so it hashes them itself too. Called once at startup; with it on, only the transformer can. */
export function initBrainNameHashing(): void {
  if (config.enc.enableDbEncryption) return;
  const names = derivedKey('names/v1').toString('hex');
  setBrainHashKey(names);
  setReadersKey(names);
}
