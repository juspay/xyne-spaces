import { transaction } from '../base';
import { UserActivationService } from '@/services/userActivationService';
import { UserStatus } from '@xyne/shared';
import { db } from '@/database/client';
import { revokeGrantsOnRemoval } from '@/services/dlp/grantRevocation';


export function bulkUpdateUserStatusTx(self: UserActivationService, batch: string[], workspaceId: string, status: UserStatus) {
  return transaction(['User', 'UserAssignmentState', 'UserExpertiseMapping', 'UserGroupMapping', 'PiiRevealGrant'], 'bulkUpdateUserStatus: user status update with assignment-state teardown must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await tx.user.updateMany({
      where: { id: { in: batch }, workspaceId },
      data: {
        status,
        leftAt: status === UserStatus.INACTIVE ? new Date() : null
      }
    });

    // When deactivating, remove the users from every user group in the
    // workspace and tear down their assignment-related state. These tables
    // are keyed by userId, so deleting by userId clears the rows across all
    // groups. The auto-assignment engine builds its candidate pool from
    // user_group_mappings (and gates on user_assignment_states), so removing
    // these rows takes the user out of all auto-assignment routing.
    if (status === UserStatus.INACTIVE) {
      await tx.userGroupMapping.deleteMany({
        where: { userId: { in: batch } }
      });
      await tx.userAssignmentState.deleteMany({
        where: { userId: { in: batch } }
      });
      await tx.userExpertiseMapping.deleteMany({
        where: { userId: { in: batch } }
      });
      // DLP: a deactivated user loses every reveal grant; reactivating does not bring them back.
      for (const userId of batch) {
        await revokeGrantsOnRemoval(tx, { kind: 'WORKSPACE', workspaceId, userId });
      }
    }
  });
}

/**
 * A user's name and/or status from an external directory sync (Mettle). When the status becomes
 * INACTIVE, the user's DLP reveal grants are revoked in the same transaction.
 */
export function updateSyncedUserTx(userId: string, data: { name?: string; status?: UserStatus }) {
  return transaction(['User', 'PiiRevealGrant'], 'directory sync: a status change to INACTIVE and the revoke of the reveal grants must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const user = await tx.user.update({ where: { id: userId }, data, select: { id: true, workspaceId: true } });
    if (data.status === UserStatus.INACTIVE) {
      await revokeGrantsOnRemoval(tx, { kind: 'WORKSPACE', workspaceId: user.workspaceId, userId: user.id });
    }
    return user;
  });
}
