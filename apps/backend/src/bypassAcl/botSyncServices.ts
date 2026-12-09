import { db } from '@/database/client';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service.js';
import { asSystem } from './base';

/**
 * Server start: syncs the code-defined bots into every workspace. No tenant context exists yet, and
 * the sync reads and writes org-level rows (OrgMember) that carry no workspaceId.
 */
export function syncAllBotUsersForEveryWorkspace(): Promise<void> {
  return asSystem(
    ['Workspace', 'User', 'OrgMember'],
    'server start: bot sync into every workspace; no tenant context exists yet',
    async () => {
      const workspaces = await db.workspace.findMany({ select: { id: true } });
      for (const ws of workspaces) {
        await unifiedBotUserService.syncAllBotUsers(ws.id);
      }
    },
  );
}
