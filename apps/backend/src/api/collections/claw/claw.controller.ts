import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { collectionController } from '@/controllers/collectionController';
import { controller } from '@/framework/api';

// ─── The knowledge base for a Claw agent's bot (/collections/claw/...) ──────────────
// Claw's KB tools call these with the agent's app token, so `user` is the agent's bot and the
// agent reads only what its bot can access. The reads are the dashboard's, shared with
// CollectionController: accessibleFor (GET /collections/accessible) and latestItemFile
// (GET /collections/items/:itemId/download).
// `items` (the Spaces MCP tools' file lookup) reads the replica with the caller's collection-item
// ACL and workspace.

/** GET /collections/claw/accessible */
export const clawAccessibleCollections = controller(api.collections.claw.accessible, async ({ user, query }) =>
  collectionController.accessibleFor(user, query),
);

/** GET /collections/claw/items/:itemId/download */
export const clawDownloadCollectionItem = controller(api.collections.claw.download, async ({ user, params }, reply) =>
  collectionController.latestItemFile(user, params.itemId, reply),
);

/** GET /collections/claw/items?fileIds=: the current version of each file, when its collection is readable. */
export const clawCollectionItems = controller(api.collections.claw.items, async ({ query, user }) => {
  const reader = clawReader(user);
  const items = await reader.db.collectionItem.findMany({
    where: await reader.scope('collectionItem', { fileId: { in: query.fileIds }, isLatest: true, deletedAt: null }),
    select: { id: true, fileId: true },
  });
  return { items };
});
