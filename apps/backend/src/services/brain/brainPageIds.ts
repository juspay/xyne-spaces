/**
 * How the backend names a page of a Brain. Its slug ("asha-k", "2026-12-07-acme-deal") can name a person or a deal, so
 * it is stored nowhere readable: not in brain_pages, a file's name, the search index or a log. In its place stands the
 * page's id, a hash of the slug under the Brain's key (brainHash.ts), with the Brain's owner in
 * it: the same slug always gives the same id, so a page is found by its slug and a link to it resolves with no lookup.
 *
 * What stores or changes a page sends the slug's digest (@xyne/brain-core `pageDigest`), and the slug itself sealed,
 * for the links people and the agent see. Only a request to open a page may name it by slug; it is hashed on arrival.
 */
import { PAGE_ID_RE, pageDigest, SLUG_RE } from '@xyne/brain-core';
import { brainHash } from './brainHash';

/** The id of the page (or task) with this digest in `ownerUserId`'s Brain. */
export function pageIdOf(ownerUserId: string, digest: string): string {
  return `p_${brainHash(`brain-page:${ownerUserId}:${digest}`).slice(0, 20)}`;
}

/** The id of the task with this digest (@xyne/brain-core `taskDigest`): the same task of the same source always gets the same one. */
export function taskIdOf(ownerUserId: string, digest: string): string {
  return `t_${brainHash(`brain-task:${ownerUserId}:${digest}`).slice(0, 12)}`;
}

/** The id of the page with this slug, or of the task with this task id. */
export function pageIdOfName(ownerUserId: string, name: string): string {
  return pageIdOf(ownerUserId, pageDigest(name));
}

/** The page a request asks for, by its id, its digest or its slug. Null for anything else. */
export function askedPageId(ownerUserId: string, asked: string): string | null {
  if (PAGE_ID_RE.test(asked)) return asked;
  if (/^[0-9a-f]{64}$/.test(asked)) return pageIdOf(ownerUserId, asked);
  return SLUG_RE.test(asked) ? pageIdOfName(ownerUserId, asked) : null;
}

/** The name of a page's file in the Knowledge Base. */
export const pageFileName = (pageId: string): string => `${pageId}.md`;
