import { api } from '@xyne/spec';
import { collectionController } from '@/controllers/collectionController';
import { controller } from '@/framework/api';

// ─── The knowledge base for a Claw agent's bot (/collections/claw/...) ──────────────
// Claw's KB tools call these with the agent's app token, so `user` is the agent's bot and the
// agent reads only what its bot can access. The reads are the dashboard's, shared with
// CollectionController: accessibleFor (GET /collections/accessible) and latestItemFile
// (GET /collections/items/:itemId/download).

/** GET /collections/claw/accessible */
export const clawAccessibleCollections = controller(api.collections.claw.accessible, async ({ user, query }) =>
  collectionController.accessibleFor(user, query),
);

/** GET /collections/claw/items/:itemId/download */
export const clawDownloadCollectionItem = controller(api.collections.claw.download, async ({ user, params }, reply) =>
  collectionController.latestItemFile(user, params.itemId, reply),
);
