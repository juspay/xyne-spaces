import { createHash, createHmac } from "node:crypto";

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/**
 * The key a Brain's names are hashed under: BRAIN_HASH_KEY, which only the transformer has. A page's name, a person's
 * and a task's text are easy to guess, so nobody else may be able to hash a guess: Claw and the browser send them
 * sealed, and the backend gets the hash alone. Only with encryption off, where the backend reads the files itself, does
 * it set a key here (services/brain/brainHash.ts).
 */
let brainHashKey: Buffer | null = null;

/** Sets the key (32 bytes, hex), once at startup. Claw never does: it sends names sealed. */
export function setBrainHashKey(hexKey: string): void {
  brainHashKey = Buffer.from(hexKey, "hex");
}

function keyed(kind: "page" | "person" | "task", text: string): string {
  if (!brainHashKey) throw new Error("a Brain name is hashed only where setBrainHashKey() was called");
  return createHmac("sha256", brainHashKey).update(`${kind}:${text}`).digest("hex");
}

/**
 * A page's name (its slug) as the backend gets it: hashed under the key. The page's id is made of it (backend
 * services/brain/brainPageIds.ts), and the slug itself is kept sealed. The agent writes and links by slug.
 */
export function pageDigest(slug: string): string {
  return keyed("page", slug);
}

/** A source's id: one per version of a Knowledge Base file, so a new version is a new source. */
export function sourceIdOf(fileId: string, versionNumber: number): string {
  return `s_${sha256(`${fileId}:${versionNumber}`).slice(0, 12)}`;
}

/** A folder's id from the brain's owner and the folder's path in the brain ("sources/calls"). */
export function folderIdOf(ownerId: string, path: string): string {
  return `fd_${sha256(`${ownerId}\n${path}`).slice(0, 16)}`;
}

/** The Vespa document id: the same source or page id in two brains stays two documents. */
export function vespaDocId(ownerId: string, id: string): string {
  return `${ownerId}~${id}`;
}

/** A page's id, everywhere it is stored: the index, brain_pages and its file's name (`<id>.md`). */
export const PAGE_ID_RE = /^p_[0-9a-f]{20}$/;
export const SOURCE_ID_RE = /^s_[0-9a-f]{12}$/;

/** Lowercase words only, so "Aman Asrani", "aman-asrani" and "AMAN ASRANI" compare equal. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A person's name as the backend gets it, hashed under the key: the same for every spelling `normalizeName` makes equal, "" for one with no letter or digit. */
export function nameDigest(name: string): string {
  const normalized = normalizeName(name);
  return normalized ? keyed("person", normalized) : "";
}

/** The longest name of a person: a longer text is not taken for one. */
export const NAME_MAX = 100;

/** Whether `text` can be a person's name: one line of at most NAME_MAX characters. */
export function isName(text: string): boolean {
  return text.trim() !== "" && [...text].length <= NAME_MAX && !/\p{Cc}/u.test(text);
}
