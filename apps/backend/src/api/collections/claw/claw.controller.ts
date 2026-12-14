import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Knowledge-base files for Claw (/collections/claw/...) ─────────────────────
// Reads the replica with the caller's collection-item ACL and workspace.

/** GET /collections/claw/items?fileIds=: the current version of each file, when its collection is readable. */
export const clawCollectionItems = controller(api.collections.claw.items, async ({ query, user }) => {
  const reader = clawReader(user);
  const items = await reader.db.collectionItem.findMany({
    where: await reader.scope('collectionItem', { fileId: { in: query.fileIds }, isLatest: true, deletedAt: null }),
    select: { id: true, fileId: true },
  });
  return { items };
});
