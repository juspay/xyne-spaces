import { BRAIN_SOURCES_SCOPE, SOURCE_ID_RE, sourceIdOf } from '@xyne/brain-core';
import { db } from '@/database/client';
import { findBrainRoot, type BrainRoot } from '@/services/brain/brainCollection';

/**
 * Where a Brain file sits in the Knowledge Base, so a citation (Ask AI) or a footnote / wiki link
 * (the KB viewer) can open it (review R-4, R-5).
 *
 * A source id is `sourceIdOf(fileId, version)`, a one-way hash, and a page is known by its docId
 * (`pageDocId(owner, slug)`) or its slug. Both are resolved here, and only in the caller's own Brain:
 * the Brain root is looked up by the caller (scopeType BRAIN, scopeId = the caller), and pages by
 * `brain_pages.ownerUserId = the caller`. An id of anyone else's Brain resolves to nothing.
 */
export interface BrainFileLink {
  /** The collection item of the cited version (a page: its latest version). */
  collectionItemId: string;
  /** The Brain root collection. */
  collectionId: string;
  /** The item's folder (sources/calls, wiki/event …). */
  folderId: string;
  fileId: string;
  versionNumber: number;
  /** False when a newer version of the file exists: `url` opens the newest one. */
  isLatestVersion: boolean;
  /** The item's file name, with its extension (the viewers pick a renderer by it). */
  fileName: string;
  /**
   * The KB file viewer's path for the file's latest version:
   * `/<workspaceId>/knowledge-base/_/<ownerUserId>/<brainRootId>/<folderId>/<itemId>`, with
   * `?version=<n>` when the cited version is an older one.
   */
  url: string;
}

/** The Brain's owner: the caller. */
export interface BrainOwner {
  userId: string;
  workspaceId: string;
}

const ITEM_FIELDS = { id: true, fileId: true, versionNumber: true, isLatest: true, collectionId: true, name: true } as const;

interface ItemRow {
  id: string;
  fileId: string;
  versionNumber: number;
  isLatest: boolean;
  collectionId: string;
  name: string;
}

/** At most this many ids are resolved per call. */
export const LINKS_MAX = 200;

/**
 * The KB file viewer's path for an item of a Brain. A Brain root has no project (`_`) and its scope
 * is the owner, so the channel segment is the owner's user id (KbContentsShell's `onOpenFile`).
 */
export function brainFileUrl(
  workspaceId: string,
  root: Pick<BrainRoot, 'id' | 'ownerId'>,
  folderId: string,
  itemId: string,
  olderVersion?: number,
): string {
  const folder = folderId && folderId !== root.id ? folderId : '_';
  const segments = [workspaceId, 'knowledge-base', '_', root.ownerId, root.id, folder, itemId].map(encodeURIComponent);
  return `/${segments.join('/')}${olderVersion !== undefined ? `?version=${olderVersion}` : ''}`;
}

/** The link of `item`; `latest` is the newest version of the same file, when it is another item. */
function linkOf(owner: BrainOwner, root: BrainRoot, item: ItemRow, latest: ItemRow | undefined): BrainFileLink {
  const opened = latest ?? item;
  const isLatestVersion = item.isLatest || opened.id === item.id;
  return {
    collectionItemId: item.id,
    collectionId: root.id,
    folderId: item.collectionId,
    fileId: item.fileId,
    versionNumber: item.versionNumber,
    isLatestVersion,
    fileName: item.name,
    url: brainFileUrl(owner.workspaceId, root, opened.collectionId, opened.id, isLatestVersion ? undefined : item.versionNumber),
  };
}

function uniqueCapped(ids: readonly string[], valid: (id: string) => boolean): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter(valid))].slice(0, LINKS_MAX);
}

/**
 * Source ids → their files, in the caller's Brain. A Brain is small, so its source items (every
 * version, in the sources folders) are scanned and hashed: `sourceIdOf` cannot be reversed.
 */
export async function brainSourceLinks(owner: BrainOwner, sourceIds: readonly string[]): Promise<Map<string, BrainFileLink>> {
  const out = new Map<string, BrainFileLink>();
  const wanted = new Set(uniqueCapped(sourceIds, (id) => SOURCE_ID_RE.test(id)));
  if (wanted.size === 0) return out;

  const root = await findBrainRoot(owner.userId, owner.workspaceId);
  if (!root) return out;
  const folders = await db.collection.findMany({
    where: { rootCollectionId: root.id, scopeType: BRAIN_SOURCES_SCOPE, deletedAt: null },
    select: { id: true },
  });
  if (folders.length === 0) return out;
  const items: ItemRow[] = await db.collectionItem.findMany({
    where: { rootCollectionId: root.id, deletedAt: null, collectionId: { in: folders.map((folder) => folder.id) } },
    select: ITEM_FIELDS,
  });

  const latestByFile = new Map(items.filter((item) => item.isLatest).map((item) => [item.fileId, item]));
  for (const item of items) {
    const sourceId = sourceIdOf(item.fileId, item.versionNumber);
    if (wanted.has(sourceId) && !out.has(sourceId)) out.set(sourceId, linkOf(owner, root, item, latestByFile.get(item.fileId)));
  }
  return out;
}

/**
 * Pages → their files (latest version), in the caller's Brain, through `brain_pages`
 * (ownerUserId + pageId or slug → fileId). Keyed by the id asked for: a docId (`p_…`) or a slug.
 */
async function pageLinks(owner: BrainOwner, by: 'pageId' | 'slug', ids: readonly string[]): Promise<Map<string, BrainFileLink>> {
  const out = new Map<string, BrainFileLink>();
  const wanted = uniqueCapped(ids, (id) => id.length > 0 && id.length <= 200);
  if (wanted.length === 0) return out;

  const rows = await db.brainPage.findMany({
    where: {
      ownerUserId: owner.userId,
      workspaceId: owner.workspaceId,
      ...(by === 'pageId' ? { pageId: { in: wanted } } : { slug: { in: wanted } }),
    },
    select: { pageId: true, slug: true, fileId: true },
  });
  if (rows.length === 0) return out;
  const root = await findBrainRoot(owner.userId, owner.workspaceId);
  if (!root) return out;
  const items: ItemRow[] = await db.collectionItem.findMany({
    where: { rootCollectionId: root.id, fileId: { in: [...new Set(rows.map((row) => row.fileId))] }, isLatest: true, deletedAt: null },
    select: ITEM_FIELDS,
  });
  const itemByFile = new Map(items.map((item) => [item.fileId, item]));
  for (const row of rows) {
    const item = itemByFile.get(row.fileId);
    if (item) out.set(by === 'pageId' ? row.pageId : row.slug, linkOf(owner, root, item, undefined));
  }
  return out;
}

/** Page docIds (`p_…`, as the search index answers them) → their files. */
export const brainPageLinksByDocId = (owner: BrainOwner, docIds: readonly string[]) => pageLinks(owner, 'pageId', docIds);

/** Page slugs (as `[[slug]]` links name them) → their files. */
export const brainPageLinksBySlug = (owner: BrainOwner, slugs: readonly string[]) => pageLinks(owner, 'slug', slugs);
