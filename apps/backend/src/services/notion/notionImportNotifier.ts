/**
 * Tells a user about their Notion import wherever they are in the app: a toast (notification) and an
 * Activity item, like collectionIngestionNotifier.
 * - Ready to organise: removed once they import or discard, so it never lingers as a stale to-do.
 * - A page they were waiting on (it failed for them: no creator on Spaces) is now in Spaces: removed
 *   once they import again.
 * Never breaks the import.
 */
import { ActivityClassification, NotificationType } from '@xyne/shared';
import { notificationService } from '@/notification-service';
import { activityService } from '@/services/activity/activityService';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { runInRequestContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';

const ACTIVITY_SOURCE = 'notion_import';
const PAGE_AVAILABLE_SOURCE = 'notion_page_available';
const pageAvailableId = (userId: string, pageKey: string) => `${userId}:${pageKey}`;

/** The activity is the user's own, so it is written as them; skipped when they can no longer act there. */
async function asActivityOwner(userId: string, workspaceId: string, fn: () => Promise<unknown>): Promise<void> {
  const identity = await getUserIdentityData(userId, workspaceId);
  if (!identity) {
    logger.warn('[NotionMigration] Skipped activity: user can no longer act in the workspace', { userId, workspaceId });
    return;
  }
  await runInRequestContext(identityRequest(identity), fn);
}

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
    await asActivityOwner(job.userId, job.workspaceId, () => activityService.createActivity({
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
    await asActivityOwner(job.userId, job.workspaceId, () => activityService.deleteActivitiesBySource(ACTIVITY_SOURCE, job.id));
  } catch (err) {
    logger.warn('[NotionMigration] Could not remove the ready-to-organise activity', { jobId: job.id, err: String(err) });
  }
}

/** A page that failed in their import (no creator on Spaces) is now in Spaces: import again to get access. */
export async function notifyNotionPageAvailable(userId: string, workspaceId: string, pageKey: string, title: string): Promise<void> {
  const send = (): Promise<string> =>
    notificationService.sendNotification(
      userId,
      NotificationType.NOTION_PAGE_AVAILABLE,
      `“${title}” is now in Spaces`,
      'It failed in your Notion import. Import from Notion again to get your access.',
      { workspaceId, pageKey },
      `/${workspaceId}/migrations/notion`,
    );
  try {
    await send().catch(async (err: unknown) => {
      if (!(err instanceof Error && /not initialized/i.test(err.message))) throw err;
      await notificationService.initialize();
      await send();
    });
  } catch (err) {
    logger.warn('[NotionMigration] Could not send the page-available notification', { pageKey, err: String(err) });
  }
  try {
    await asActivityOwner(userId, workspaceId, async () => {
      await activityService.deleteActivitiesBySource(PAGE_AVAILABLE_SOURCE, pageAvailableId(userId, pageKey));
      await activityService.createActivity({
        userId,
        actorId: userId,
        actorAction: 'notion_page_available',
        actionSource: PAGE_AVAILABLE_SOURCE,
        actionSourceId: pageAvailableId(userId, pageKey),
        workspaceId,
        classification: ActivityClassification.ACTIONABLE,
        blockId: title, // the page title, rendered by NotionPageAvailableActivity
      });
    });
  } catch (err) {
    logger.warn('[NotionMigration] Could not record the page-available activity', { pageKey, err: String(err) });
  }
}

/** They imported again: the "now in Spaces" items for the pages this import reached are done. */
export async function clearNotionPageAvailable(userId: string, workspaceId: string, pageKeys: string[]): Promise<void> {
  if (!pageKeys.length) return;
  try {
    await asActivityOwner(userId, workspaceId, () =>
      activityService.deleteActivitiesBySourceIds(PAGE_AVAILABLE_SOURCE, pageKeys.map(key => pageAvailableId(userId, key))),
    );
  } catch (err) {
    logger.warn('[NotionMigration] Could not remove page-available activities', { err: String(err) });
  }
}
