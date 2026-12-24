/**
 * How brain_pages holds people: a keyed hash to match them by (`personKeys`, `ownerKey`, `taskForKey`), and the one
 * name a row shows as ciphertext (`owner`, `taskFor`). No name is in the table readable.
 *
 * The backend never hashes a name. The encryption service answers with a digest of each (the `nameDigests` fact,
 * `brain.plain` for a file job), hashed under a key only the transformer has; its hash (brainHash.ts) is stored. The Brain's owner is part of it: the same person
 * has another key in another Brain, and rows of two Brains can't be linked by it.
 */
import type { UnreadableString } from '@xyne/spec';
import { brainHash } from './brainHash';

/** The key of the person with this digest in `ownerUserId`'s Brain. */
export function personKeyOf(ownerUserId: string, digest: string): string {
  return brainHash(`brain-person:${ownerUserId}:${digest}`);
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
