/**
 * A person's brain lives in the Knowledge Base as one private collection (brain-ingest-flow.md, section 4):
 *
 *   Brain              scopeType BRAIN          private, owner = the person, no shares, no agent grants
 *   ├── sources/       scopeType BRAIN_SOURCES  calls/ (written by the build run), uploads/ (the person's files)
 *   └── wiki/          scopeType BRAIN_WIKI     thing/, event/ (written by the build run)
 *
 * Sub-folders copy their parent's scopeType when they're created (the createFolder mutator and the upload's
 * auto-folders), so a file's area is known from its folder's scopeType with no walk up the tree.
 */
import { CollectionRole } from '@xyne/shared';
import {
  BRAIN_COLLECTION_NAME,
  BRAIN_FOLDERS,
  BRAIN_SCOPE,
  BRAIN_SOURCES_SCOPE,
  BRAIN_TASKS_SCOPE,
  BRAIN_WIKI_SCOPE,
  isBrainScope,
} from '@xyne/brain-core';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';

export type BrainArea = 'sources' | 'wiki' | 'tasks';

export interface BrainRoot {
  id: string;
  ownerId: string;
  workspaceId: string;
}

export interface BrainFolders {
  root: BrainRoot;
  /** Folder path ("sources/calls") → collection id. */
  byPath: Record<string, string>;
}

/**
 * The person's Brain root in this workspace, or null when they don't have one yet. Runs at every
 * sign-in, so it looks the root up by scope (scopeType BRAIN, scopeId = the person), the
 * collections' (scopeType, scopeId, deletedAt) index, instead of scanning their collections.
 */
export async function findBrainRoot(userId: string, workspaceId: string): Promise<BrainRoot | null> {
  const root = await db.collection.findFirst({
    where: { scopeType: BRAIN_SCOPE, scopeId: userId, deletedAt: null, ownerId: userId, workspaceId, parentId: null },
    select: { id: true, ownerId: true, workspaceId: true },
  });
  return root ? { id: root.id, ownerId: root.ownerId, workspaceId: root.workspaceId! } : null;
}

/** The ids of the Brain's folders, by path. A folder left behind in a deleted one has no path: it is not listed. */
export async function foldersOf(root: BrainRoot): Promise<Record<string, string>> {
  const all = await db.collection.findMany({
    where: { rootCollectionId: root.id, deletedAt: null, parentId: { not: null } },
    select: { id: true, parentId: true, name: true },
  });
  const byId = new Map(all.map((folder) => [folder.id, folder]));

  /** A folder's path under the root, e.g. "sources/uploads"; null when a folder above it is gone. */
  const pathOf = (id: string): string | null => {
    const names: string[] = [];
    let folder = byId.get(id);
    while (folder) {
      names.unshift(folder.name);
      if (folder.parentId === root.id) return names.join('/');
      folder = byId.get(folder.parentId!);
    }
    return null;
  };
  // Without the check a left-behind "tasks" would take the place of the Brain's own.
  return Object.fromEntries(all.flatMap((folder) => {
    const path = pathOf(folder.id);
    return path === null ? [] : [[path, folder.id]];
  }));
}

/** Create the Brain's fixed folders that don't exist yet (parents first); returns every folder by path. */
export async function createMissingFolders(root: BrainRoot, userId: string, workspaceId: string): Promise<Record<string, string>> {
  const byPath = await foldersOf(root);
  for (const folder of BRAIN_FOLDERS) {
    if (byPath[folder.path]) continue;

    const lastSlash = folder.path.lastIndexOf('/');
    const isTopLevel = lastSlash < 0;
    const parentId = isTopLevel ? root.id : byPath[folder.path.slice(0, lastSlash)]!;
    const created = await db.collection.create({
      data: {
        workspaceId,
        parentId,
        ownerId: userId,
        name: folder.path.slice(lastSlash + 1),
        scopeType: folder.scopeType,
        scopeId: userId,
        isPrivate: true,
        rootCollectionId: root.id,
        createdAt: new Date(),
      },
      select: { id: true },
    });
    byPath[folder.path] = created.id;
  }
  return byPath;
}

export async function createRoot(userId: string, workspaceId: string): Promise<BrainRoot> {
  const now = new Date();
  const root = await db.collection.create({
    data: {
      workspaceId,
      ownerId: userId,
      name: BRAIN_COLLECTION_NAME,
      description: 'Your second brain: sources you add and the pages built from them. Private to you.',
      scopeType: BRAIN_SCOPE,
      scopeId: userId,
      isPrivate: true,
      createdAt: now,
    },
    select: { id: true },
  });
  // A root points at itself, as the createCollection mutator does.
  await db.collection.update({ where: { id: root.id }, data: { rootCollectionId: root.id } });
  await db.collectionPermission.create({
    data: {
      workspaceId,
      collectionId: root.id,
      userId,
      role: CollectionRole.OWNER,
      canShare: false,
      grantedBy: userId,
      createdAt: now,
    },
  });
  logger.info('[brain] created Brain collection', { userId, workspaceId, collectionId: root.id });
  return { id: root.id, ownerId: userId, workspaceId };
}

/** Where a KB file sits in a brain, or null when it isn't in one. */
export interface BrainLocation {
  root: BrainRoot;
  area: BrainArea;
  /** The folder's path under the root, e.g. "sources/uploads" or "wiki/event". */
  folderPath: string;
}

/** Where `item` sits in a brain: one lookup for its folder (scopeType) and one for its root. */
export async function brainLocationOf(item: {
  rootCollectionId: string;
  collectionId: string;
}): Promise<BrainLocation | null> {
  const folder = await db.collection.findUnique({
    where: { id: item.collectionId },
    select: { scopeType: true },
  });
  if (!folder || !isBrainScope(folder.scopeType)) return null;
  const root = await db.collection.findUnique({
    where: { id: item.rootCollectionId },
    select: { id: true, ownerId: true, workspaceId: true, scopeType: true, deletedAt: true },
  });
  if (!root || root.scopeType !== BRAIN_SCOPE || root.deletedAt) return null;
  const brainRoot = { id: root.id, ownerId: root.ownerId, workspaceId: root.workspaceId! };
  const byPath = await foldersOf(brainRoot);
  const folderPath = Object.entries(byPath).find(([, id]) => id === item.collectionId)?.[0] ?? '';
  const areaByScope: Record<string, BrainArea> = {
    [BRAIN_SOURCES_SCOPE]: 'sources',
    [BRAIN_WIKI_SCOPE]: 'wiki',
    [BRAIN_TASKS_SCOPE]: 'tasks',
  };
  const area = folder.scopeType ? areaByScope[folder.scopeType] : undefined;
  if (!area) return null;
  return { root: brainRoot, area, folderPath };
}

/**
 * Where an upload into `collectionId` (and optional `parentId` folder) may go when the collection is a
 * Brain: only `sources/uploads` (a drop on the root lands there). Null when it isn't a Brain.
 */
export async function brainUploadTarget(
  collectionId: string,
  parentId: string | null | undefined,
): Promise<{ folderId: string } | { refused: string } | null> {
  const target = await db.collection.findUnique({
    where: { id: parentId || collectionId },
    select: { id: true, rootCollectionId: true, scopeType: true },
  });
  if (!target || !isBrainScope(target.scopeType)) return null;
  const rootId = target.rootCollectionId ?? target.id;
  // The folder must be in the collection the upload names (its access was checked on that one).
  if (rootId !== collectionId) return { refused: 'That folder is not in this collection' };
  const root = await db.collection.findUnique({ where: { id: rootId }, select: { id: true, ownerId: true, workspaceId: true } });
  if (!root) return null;
  const byPath = await foldersOf({ id: root.id, ownerId: root.ownerId, workspaceId: root.workspaceId! });
  const uploads = byPath['sources/uploads'];
  if (!uploads) return { refused: 'Your Brain is still being set up; try again in a moment' };

  // The Brain itself or `sources`: the files go into `sources/uploads`.
  if (target.id === root.id || target.id === byPath['sources']) return { folderId: uploads };

  // `sources/uploads`, or a folder the person made inside it: the files go there.
  const targetPath = Object.entries(byPath).find(([, id]) => id === target.id)?.[0] ?? '';
  if (targetPath === 'sources/uploads' || targetPath.startsWith('sources/uploads/')) return { folderId: target.id };

  return { refused: 'Add files to your Brain\'s sources/uploads folder' };
}
