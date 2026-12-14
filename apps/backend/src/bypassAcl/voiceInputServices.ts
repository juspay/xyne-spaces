import { UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { inWorkspace } from './base';

/**
 * Names of the workspace's bots, for voice-input keyterms. Read as the asking user, in their
 * workspace: the user ACL would show only the users this person may see, and every bot counts.
 */
export function listWorkspaceBotNames(user: { userId: string; workspaceId: string }): Promise<string[]> {
  return inWorkspace(
    ['User'],
    'voice-input keyterms: every bot of the workspace, not only the ones this user can see',
    { userId: user.userId, workspaceId: user.workspaceId },
    async () => {
      const bots = await db.user.findMany({
        where: { userType: UserType.BOT, workspaceId: user.workspaceId },
        select: { name: true },
        orderBy: { name: 'asc' },
      });
      return bots.map((b) => (b.name || '').trim()).filter(Boolean);
    },
  );
}
