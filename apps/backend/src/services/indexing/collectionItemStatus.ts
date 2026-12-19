import { IngestionStatus } from '@xyne/shared';
import { db } from '@/database/client';
import { maybeNotifyCollectionIngestionComplete } from '@/services/collectionIngestionNotifier';
import { logger } from '@/utils/logger';
import { SubApp } from '@/vespa/src/types';

/**
 * Update ingestionStatus for a collection item identified by fileId. No-op for non-collection file jobs. Shared by the
 * Vespa file worker and the indexing orchestrator, so both mark a knowledge-base file the same way.
 */
export async function updateCollectionItemStatus(fileId: string, app: SubApp | string | undefined, status: IngestionStatus): Promise<void> {
  if (app !== SubApp.COLLECTIONS) return;
  try {
    const item = await db.collectionItem.findFirst({
      where: { fileId, isLatest: true },
      select: { id: true },
    });
    if (item) {
      await db.collectionItem.update({
        where: { id: item.id },
        data: { ingestionStatus: status },
      });
      // When a file reaches a terminal state, check whether the whole
      // collection is now done and, if so, notify the owner (fire-and-forget).
      if (status === IngestionStatus.COMPLETED || status === IngestionStatus.FAILED) {
        void maybeNotifyCollectionIngestionComplete(fileId).catch(() => {});
      }
    }
  } catch (err) {
    logger.warn(`[VESPA_FILE_WORKER] Failed to update ingestionStatus for ${fileId}`, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
