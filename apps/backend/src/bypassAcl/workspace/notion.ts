import { inWorkspace } from '../base';
import { activityService, type CreateActivityParams } from '@/services/activity/activityService';
import {
  canvasCreator,
  importNotionTree,
  listChannelFolders,
  listNotionPages,
  listPlaceableChannels,
  notionUsersOnSpaces,
  resolveNotionImportTarget,
  type NotionImportEvents,
  type NotionImportPlan,
  type NotionPageAccess,
} from '@/services/notion/notionCanvasImporter';
import type { NotionUser } from '@/services/notion/notionApiCollector';

/** Relocated from notion-migration.controller.ts's notionChannels / approveOrganised. */
export function listPlaceableChannelsInWorkspace(userId: string, workspaceId: string) {
  return inWorkspace(
    ['Channel', 'ChannelParticipant'],
    'Notion Organise lists the channels the importer can place pages into, scoped to their workspace',
    { userId, workspaceId },
    () => listPlaceableChannels(userId, workspaceId),
  );
}

/** Relocated from notion-migration.controller.ts's notionChannelFolders / approveOrganised. */
export function listChannelFoldersInWorkspace(userId: string, workspaceId: string, channelId: string) {
  return inWorkspace(
    ['ChannelParticipant', 'CanvasFolder'],
    'Notion Organise lists folders in one of the importer\'s channels, scoped to their workspace',
    { userId, workspaceId },
    () => listChannelFolders(userId, workspaceId, channelId),
  );
}

/** Relocated from notion-migration.jobs.ts's collectCombined. */
export function notionUsersOnSpacesInWorkspace(userId: string, workspaceId: string, users: NotionUser[]) {
  return inWorkspace(
    ['User'],
    'Notion collect matches Notion users to Spaces users across the workspace, not just those the importer can see',
    { userId, workspaceId },
    () => notionUsersOnSpaces(users, workspaceId),
  );
}

/** Relocated from notion-migration.jobs.ts's collectCombined. */
export function canvasCreatorInWorkspace(userId: string, workspaceId: string, key: string) {
  return inWorkspace(
    ['Canvas'],
    'Notion collect checks whether a page is already in Spaces anywhere in the workspace',
    { userId, workspaceId },
    () => canvasCreator(key, workspaceId),
  );
}

/** Relocated from notion-migration.jobs.ts's collectAndStage. */
export function listNotionPagesInWorkspace(
  userId: string,
  workspaceId: string,
  dir: string,
  access: Record<string, NotionPageAccess>,
) {
  return inWorkspace(
    ['Canvas', 'User'],
    'Notion collect lists the staged pages against canvases and users across the workspace',
    { userId, workspaceId },
    () => listNotionPages(dir, workspaceId, userId, access),
  );
}

/** Relocated from notion-migration.jobs.ts's ingest. */
export function importNotionTreeInWorkspace(
  userId: string,
  workspaceId: string,
  dir: string,
  plan: NotionImportPlan,
  events: NotionImportEvents,
) {
  return inWorkspace(
    [],
    'Notion ingest is a background job detached from the request, writing canvases for the whole workspace',
    { userId, workspaceId },
    async () => {
      const target = await resolveNotionImportTarget({ userId, workspaceId });
      return importNotionTree(dir, target, plan, events);
    },
  );
}

/** Relocated from notionImportNotifier.ts's notifyNotionImportReady. */
export function createNotionActivityInWorkspace(userId: string, workspaceId: string, activity: CreateActivityParams): Promise<void> {
  return inWorkspace(
    ['Activity'],
    'Notion import notifications run outside a request, so the activity is scoped to the importer\'s workspace',
    { userId, workspaceId },
    () => activityService.createActivity(activity),
  );
}

/** Relocated from notionImportNotifier.ts's clearNotionImportActivity. */
export function deleteNotionActivitiesBySourceInWorkspace(
  userId: string,
  workspaceId: string,
  actionSource: string,
  actionSourceId: string,
): Promise<void> {
  return inWorkspace(
    ['Activity'],
    'Notion import notifications run outside a request, so the activity is scoped to the importer\'s workspace',
    { userId, workspaceId },
    () => activityService.deleteActivitiesBySource(actionSource, actionSourceId),
  );
}

/** Relocated from notionImportNotifier.ts's notifyNotionPageAvailable. */
export function replaceNotionActivityInWorkspace(
  userId: string,
  workspaceId: string,
  actionSource: string,
  actionSourceId: string,
  activity: CreateActivityParams,
): Promise<void> {
  return inWorkspace(
    ['Activity'],
    'Notion import notifications run outside a request, so the activity is scoped to the user\'s workspace',
    { userId, workspaceId },
    async () => {
      await activityService.deleteActivitiesBySource(actionSource, actionSourceId);
      await activityService.createActivity(activity);
    },
  );
}

/** Relocated from notionImportNotifier.ts's clearNotionPageAvailable. */
export function deleteNotionActivitiesBySourceIdsInWorkspace(
  userId: string,
  workspaceId: string,
  actionSource: string,
  actionSourceIds: string[],
): Promise<void> {
  return inWorkspace(
    ['Activity'],
    'Notion import notifications run outside a request, so the activity is scoped to the user\'s workspace',
    { userId, workspaceId },
    () => activityService.deleteActivitiesBySourceIds(actionSource, actionSourceIds),
  );
}
