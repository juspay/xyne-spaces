import { db } from '@/database/client';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { logger } from '@/utils/logger';

/**
 * A collection's access list is denormalized into the Vespa file doc's `permissions` array of each of its files.
 * When the list changes, a field-scoped `permissions` update is queued per file (no content re-embed); the file
 * worker recomputes the array from the root collection's rows.
 */

/** Most refresh jobs queued at once, so a large collection does not flood the queue in one burst. */
const ENQUEUE_CONCURRENCY = 25;

/** Queues a permissions-only refresh for every current file of a root collection of `workspaceId`. Returns how many were queued. */
export async function refreshCollectionFilePermissions(rootCollectionId: string, workspaceId: string): Promise<number> {
  const files = await db.collectionItem.findMany({
    where: { rootCollectionId, isLatest: true, deletedAt: null },
    select: { fileId: true },
  });
  for (let i = 0; i < files.length; i += ENQUEUE_CONCURRENCY) {
    const chunk = files.slice(i, i + ENQUEUE_CONCURRENCY);
    await Promise.all(
      chunk.map(file =>
        vespaQueue
          .addJob({ schema: fileSchema, jobType: 'update', docId: file.fileId, app: SubApp.COLLECTIONS, fields: ['permissions'], workspaceId })
          .catch(err => logger.warn(`[collectionPermissionSync] failed to queue refresh for file ${file.fileId}: ${err}`)),
      ),
    );
  }
  return files.length;
}
