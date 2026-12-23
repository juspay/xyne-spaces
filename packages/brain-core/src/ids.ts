import { createHash } from "node:crypto";

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/**
 * A page's name (its slug) as it leaves the encryption service or Claw for the backend. A slug can name a person or
 * a deal and is easy to guess, so the backend stores neither it nor this: its keyed hash is the page's id
 * (backend services/brain/brainPageIds.ts), and the slug itself is kept sealed. The agent writes and links by slug.
 */
export function pageDigest(slug: string): string {
  return sha256(slug);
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

/**
 * A name's digest as it leaves the encryption service: the same for every spelling `normalizeName` makes equal,
 * "" for one with no letter or digit. A name is easy to guess, so a digest is never stored: the backend stores its
 * keyed hash. @xyne/transform's `nameDigests` must give the same.
 */
export function nameDigest(name: string): string {
  const normalized = normalizeName(name);
  return normalized ? sha256(normalized) : "";
}

/** The longest name of a person: a longer text is not taken for one. */
export const NAME_MAX = 100;

/** Whether `text` can be a person's name: one line of at most NAME_MAX characters. */
export function isName(text: string): boolean {
  return text.trim() !== "" && [...text].length <= NAME_MAX && !/\p{Cc}/u.test(text);
}
