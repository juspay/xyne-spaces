import { inWorkspace } from '../base';
import {
  canvasCreator,
  importNotionTree,
  listNotionPages,
  notionUsersOnSpaces,
  resolveNotionImportTarget,
  type NotionImportEvents,
  type NotionImportPlan,
  type NotionPageAccess,
} from '@/services/notion/notionCanvasImporter';
import type { NotionUser } from '@/services/notion/notionApiCollector';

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
