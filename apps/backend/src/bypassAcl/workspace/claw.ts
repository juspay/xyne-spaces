import { UserStatus, UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from '../base';

/**
 * Installed-app rows of the active Claw agents whose bot user is among `userIds`: a recipient
 * fan-out, so it reads for the sender's workspace, not as the sender.
 */
export function findActiveAgentInstallRows(userIds: string[]) {
  return inWorkspace(
    ['InstalledApps', 'User'],
    "recipient fan-out: reads the agents for the sender's workspace, not as the sender",
    currentWorkspaceScope(),
    async () =>
      db.installedApps.findMany({
        where: { userId: { in: userIds }, user: { userType: UserType.AGENT, status: UserStatus.ACTIVE } },
        select: { id: true, appId: true, userId: true, user: { select: { workspaceId: true } } },
      })
  );
}
