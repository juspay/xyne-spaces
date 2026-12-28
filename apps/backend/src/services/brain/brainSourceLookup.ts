/**
 * Which of these source ids are files still in a Brain, and in which folder. A source id is a hash of its
 * file and version (sourceIdOf), so a file can't be queried by it: the ids of a Brain's source files are
 * remembered per process, and only files added since are read again. Whether a file still exists, and where
 * it is now, is always read fresh, for the ids asked for alone.
 */
import { sourceIdOf } from '@xyne/brain-core';
import { db } from '@/database/client';

interface KnownSources {
  /** sourceId → the collection item of that file version. An item's file and version never change. */
  itemOf: Map<string, string>;
  /** Items created up to here were read. */
  readTo: Date;
}

/** By Brain, least recently used first. */
const known = new Map<string, KnownSources>();
const MAX_BRAINS = 200;
/** Read again a little before the last read: a write in progress then has an earlier time. */
const OVERLAP_MS = 60_000;

/** sourceId → the folder its file is in, for those of `sourceIds` that are in the Brain. `folderIds`: its source folders. */
export async function findSources(rootId: string, folderIds: string[], sourceIds: Iterable<string>): Promise<Map<string, string>> {
  const wanted = [...new Set(sourceIds)];
  const out = new Map<string, string>();
  if (wanted.length === 0 || folderIds.length === 0) return out;

  let sources = known.get(rootId);
  if (!sources || wanted.some((id) => !sources!.itemOf.has(id))) {
    const readTo = new Date();
    const added = await db.collectionItem.findMany({
      where: {
        rootCollectionId: rootId,
        collectionId: { in: folderIds },
        ...(sources ? { createdAt: { gte: new Date(sources.readTo.getTime() - OVERLAP_MS) } } : {}),
      },
      select: { id: true, fileId: true, versionNumber: true },
    });
    const itemOf = sources?.itemOf ?? new Map<string, string>();
    for (const item of added) itemOf.set(sourceIdOf(item.fileId, item.versionNumber), item.id);
    sources = { itemOf, readTo };
  }
  known.delete(rootId);
  known.set(rootId, sources);
  if (known.size > MAX_BRAINS) known.delete(known.keys().next().value!);

  const sourceOf = new Map<string, string>();
  for (const id of wanted) {
    const itemId = sources.itemOf.get(id);
    if (itemId) sourceOf.set(itemId, id);
  }
  if (sourceOf.size === 0) return out;
  const items = await db.collectionItem.findMany({
    where: { id: { in: [...sourceOf.keys()] }, collectionId: { in: folderIds }, deletedAt: null },
    select: { id: true, collectionId: true },
  });
  for (const item of items) out.set(sourceOf.get(item.id)!, item.collectionId);
  return out;
}
