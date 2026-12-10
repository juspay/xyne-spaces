// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
/*
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { vespaQueue } from '@/queues/vespaQueue';
import { channelSchema } from '@/vespa/src/types';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { VespaInsertionStatus, VespaOperationType } from '@xyne/shared';

const db = DatabaseClient.getInstance();

export const queueWhatsAppChannelVespaJob = (channelId: string, userId: string, workspaceId?: string): void => {
  logger.info('[WhatsAppMigration] Queueing channel Vespa job', {
    channelId,
    userId,
    workspaceId,
  });
  vespaQueue.addJob({
    schema: channelSchema,
    jobType: 'feed',
    docId: channelId,
    ...(workspaceId ? { workspaceId } : {}),
  }).catch(async error => {
    logger.error('[WhatsAppMigration] Error queuing Vespa job for channel', error, { channelId });
    try {
      const ws = workspaceId
        ?? (await db.channel.findUnique({ where: { id: channelId }, select: { workspaceId: true } }))?.workspaceId;
      if (!ws) {
        throw new Error(`Could not resolve workspaceId for channel ${channelId}`);
      }
      await db.vespaInsertionLogs.create({
        data: {
          status: VespaInsertionStatus.FAILED,
          type: VespaOperationType.INSERT,
          entityId: channelId,
          entityType: channelSchema,
          namespace: NAMESPACE,
          errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
          errorDetails: JSON.stringify(error),
          userId,
          workspaceId: ws,
          createdAt: new Date(),
        },
      });
    } catch (dbError) {
      logger.error('[WhatsAppMigration] Failed to log Vespa channel insertion error', dbError, { channelId });
    }
  });
};
*/
