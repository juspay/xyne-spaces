// Ids, digests and names in a Brain file, read as @xyne/brain-core reads them (extract.ts says why this is a copy).
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

/**
 * The key a Brain's names are hashed under: BRAIN_HASH_KEY, which only the transformer has. A page's name, a person's
 * and a task's text are easy to guess, so nobody else may be able to hash a guess: Claw and the browser send them
 * sealed, and the backend gets the hash alone. Only with encryption off, where the backend reads the files itself, does
 * it set a key here (services/brain/brainHash.ts).
 */
let brainHashKey: Uint8Array | null = null;

/** Sets the key (32 bytes, hex), once at startup. */
export function setBrainHashKey(hexKey: string): void {
  brainHashKey = hexToBytes(hexKey);
}

function keyed(kind: 'page' | 'person' | 'task', text: string): string {
  if (!brainHashKey) throw new Error('a Brain name is hashed only where setBrainHashKey() was called');
  return bytesToHex(hmac(sha256, brainHashKey, utf8ToBytes(`${kind}:${text}`)));
}

/**
 * A page's name (its slug) as the backend gets it: hashed under the key. The page's id is made of it (backend
 * services/brain/brainPageIds.ts), and the slug itself is kept sealed. The agent writes and links by slug.
 */
export function pageDigest(slug: string): string {
  return keyed('page', slug);
}

/** A page's id, everywhere it is stored: the index, brain_pages and its file's name (`<id>.md`). */
export const PAGE_ID_RE = /^p_[0-9a-f]{20}$/;

export const SOURCE_ID_RE = /^s_[0-9a-f]{12}$/;

/** Lowercase words only, so "Aman Asrani", "aman-asrani" and "AMAN ASRANI" compare equal. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A person's name as the backend gets it, hashed under the key: the same for every spelling `normalizeName` makes equal, "" for one with no letter or digit. */
export function nameDigest(name: string): string {
  const normalized = normalizeName(name);
  return normalized ? keyed('person', normalized) : '';
}

/** What a new task's id is made of: the same task text from the same source always gives the same, so a rerun updates the task. */
export function taskDigest(sourceId: string, text: string): string {
  return keyed('task', `${sourceId}\n${normalizeName(text)}`);
}

/** The longest name of a person: a longer text is not taken for one. */
export const NAME_MAX = 100;

/** Whether `text` can be a person's name: one line of at most NAME_MAX characters. */
export function isName(text: string): boolean {
  return text.trim() !== '' && [...text].length <= NAME_MAX && !/\p{Cc}/u.test(text);
}
