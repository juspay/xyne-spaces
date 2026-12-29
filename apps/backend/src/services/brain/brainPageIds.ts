/**
 * How the backend names a page of a Brain. Its slug ("asha-k", "2026-12-07-acme-deal") can name a person or a deal, so
 * it is stored nowhere readable: not in brain_pages, a file's name, the search index or a log. In its place stands the
 * page's id, a hash of the slug under the Brain's key (brainHash.ts), with the Brain's owner in
 * it: the same slug always gives the same id, so a page is found by its slug and a link to it resolves with no lookup.
 *
 * A request names a page by its slug, sealed. The backend gets the slug's digest (the `brainRefs` fact, or a file's extract),
 * hashed under a key it doesn't have, so it can't tell which slug a page's id stands for by trying some.
 */
import { PAGE_ID_RE } from '@xyne/brain-core';
import { brainHash } from './brainHash';

/** The id of the page with this digest (or of the task with this task id) in `ownerUserId`'s Brain. */
export function pageIdOf(ownerUserId: string, digest: string): string {
  return `p_${brainHash(`brain-page:${ownerUserId}:${digest}`).slice(0, 20)}`;
}

/** The id of the task with this digest (@xyne/brain-core `taskDigest`): the same task of the same source always gets the same one. */
export function taskIdOf(ownerUserId: string, digest: string): string {
  return `t_${brainHash(`brain-task:${ownerUserId}:${digest}`).slice(0, 12)}`;
}

const DIGEST_RE = /^[0-9a-f]{64}$/;

/** The digests among the pages a sealed field named (`brainRefs`). */
export const digestsIn = (refs: readonly string[] | undefined): string[] => (refs ?? []).filter((ref) => DIGEST_RE.test(ref));

/** The page a request asks for, by its id or its digest. Null for anything else. */
export function askedPageId(ownerUserId: string, asked: string): string | null {
  if (PAGE_ID_RE.test(asked)) return asked;
  return DIGEST_RE.test(asked) ? pageIdOf(ownerUserId, asked) : null;
}

/** The name of a page's file in the Knowledge Base. */
export const pageFileName = (pageId: string): string => `${pageId}.md`;
