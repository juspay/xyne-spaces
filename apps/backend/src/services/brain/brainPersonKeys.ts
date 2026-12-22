/**
 * How brain_pages holds people: a keyed hash to match them by (`personKeys`, `ownerKey`, `taskForKey`), and the one
 * name a row shows as ciphertext (`owner`, `taskFor`). No name is in the table readable.
 *
 * The backend never reads a name to hash it. The encryption service answers with a digest of each (the `nameDigests`
 * fact on a write, `brain.plain` for a file job); a digest can be guessed from a list of names, so only its hash under
 * the key custom fields use (FORM_FIELD_TEXT_HASH_KEY) is stored. The Brain's owner is part of it: the same person
 * has another key in another Brain, and rows of two Brains can't be linked by it.
 */
import { nameDigest } from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { textHash } from '@xyne/transform';

/** The key of the person with this digest in `ownerUserId`'s Brain. */
export function personKeyOf(ownerUserId: string, digest: string): string {
  return textHash(`brain-person:${ownerUserId}:${digest}`);
}

/** The key of a name this process may read: a person page's slug, the Brain owner's own name. Null for no name. */
export function personKeyOfName(ownerUserId: string, name: string): string | null {
  const digest = nameDigest(name);
  return digest ? personKeyOf(ownerUserId, digest) : null;
}

/** One name of a row: its digest, and the name itself sealed. */
export interface SealedName {
  digest: string;
  name: UnreadableString | null;
}

/** The two columns of one name; both null for no name (its digest is empty). */
export function nameColumns(ownerUserId: string, { digest, name }: SealedName): { name: UnreadableString | null; key: string | null } {
  return digest ? { name, key: personKeyOf(ownerUserId, digest) } : { name: null, key: null };
}
