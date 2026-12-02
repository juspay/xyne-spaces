/**
 * Tells a user their OAuth Notion import is ready to organise, wherever they are in the app: a toast
 * (notification) and an Activity item, like collectionIngestionNotifier. The Activity item is removed
 * once they import or discard, so it never lingers as a stale to-do. Never breaks the import.
 */
import { ActivityClassification, NotificationType } from '@xyne/shared';
import { notificationService } from '@/notification-service';
import { activityService } from '@/services/activity/activityService';
import { runWithContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';

const ACTIVITY_SOURCE = 'notion_import';

interface ReadyJob {
  id: string;
  userId: string;
  workspaceId: string;
  notionWorkspace?: string;
}

export async function notifyNotionImportReady(job: ReadyJob, pages: number): Promise<void> {
  const title = 'Your Notion pages are ready to organise';
  const body = `${String(pages)} page${pages === 1 ? '' : 's'}${job.notionWorkspace ? ` from "${job.notionWorkspace}"` : ''}. Choose where they go.`;
  const send = (): Promise<string> =>
    notificationService.sendNotification(
      job.userId,
      NotificationType.NOTION_IMPORT_READY,
      title,
      body,
      { workspaceId: job.workspaceId, jobId: job.id, pages },
      `/${job.workspaceId}/migrations/notion?organise=${encodeURIComponent(job.id)}`,
    );
  try {
    await send().catch(async (err: unknown) => {
      // The producer is only initialized in some processes; initialize on demand and retry.
      if (!(err instanceof Error && /not initialized/i.test(err.message))) throw err;
      await notificationService.initialize();
      await send();
    });
  } catch (err) {
    logger.warn('[NotionMigration] Could not send the ready-to-organise notification', { jobId: job.id, err: String(err) });
  }

  try {
    await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, () =>
      activityService.createActivity({
        userId: job.userId,
        actorId: job.userId,
        actorAction: 'notion_import_ready',
        actionSource: ACTIVITY_SOURCE,
        actionSourceId: job.id,
        workspaceId: job.workspaceId,
        classification: ActivityClassification.ACTIONABLE,
        // The page count at this moment (rendered by NotionImportActivity).
        blockId: String(pages),
      }));
  } catch (err) {
    logger.warn('[NotionMigration] Could not record the ready-to-organise activity', { jobId: job.id, err: String(err) });
  }
}

/** The import was started or discarded: nothing left to organise. */
export async function clearNotionImportActivity(job: Pick<ReadyJob, 'id' | 'userId' | 'workspaceId'>): Promise<void> {
  try {
    await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, () =>
      activityService.deleteActivitiesBySource(ACTIVITY_SOURCE, job.id));
  } catch (err) {
    logger.warn('[NotionMigration] Could not remove the ready-to-organise activity', { jobId: job.id, err: String(err) });
  }
}
