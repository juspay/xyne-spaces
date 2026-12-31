import { UserStatus } from '@xyne/shared';
import { logger } from '../utils/logger';
import { DatabaseClient } from '@/database/client';
import { ticketReassignmentQueue } from '@/queues/ticketReassignmentQueue';
import { requestGroupDrain } from '@/queues/assignmentDrainQueue';
import { mtlsCertificateService } from '@/services/mtlsCertificateService';
import { bulkUpdateUserStatusTx } from '@/bypassAcl/transactions/userActivationService';
import { emailHasOnlyRemovedUserRows } from '@/bypassAcl/serviceLayerServices';
import { orgMemberActiveElsewhereQuery } from '@/bypassAcl/userServices';
import { authSessionService, AuthSessionRevokeReason } from '@/auth/core/sessions/authSessionService';
import { revokeClawDevices } from '@/services/clawAgentService';
import { redisService } from './redisService';
import type { Db } from '@/database/db';

export interface BulkStatusUpdateResult {
  successful: string[];
  failed: { userId: string; error: string }[];
  userIdsWithUnrevokedCertificates: string[];
}

/**
 * User Activation Service
 *
 * Handles bulk user activation/deactivation
 */
export class UserActivationService {
  private static instance: UserActivationService;
  prisma: Db;

  private constructor() {
    this.prisma = DatabaseClient.getInstance();
  }

  public static getInstance(): UserActivationService {
    if (!UserActivationService.instance) {
      UserActivationService.instance = new UserActivationService();
    }
    return UserActivationService.instance;
  }

  /**
   * Sleep/delay helper
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Create batches of specified size
   */
  private createBatches<T>(items: T[], batchSize: number): T[][] {
    const batches: T[][] = [];
    for (let i = 0; i < items.length; i += batchSize) {
      batches.push(items.slice(i, i + batchSize));
    }
    return batches;
  }

  /**
   * Update status for multiple users in batches of 10
   * All users in a batch must exist for the batch to succeed
   * 1 minute delay between batches
   * @param userIds - Array of user IDs to update
   * @param status - Target status (ACTIVE or INACTIVE)
   * @param workspaceId - Caller's workspace; all operations are scoped to it so a
   *                      USERS-admin cannot touch users in other workspaces/tenants
   * @returns Result with successful updates and failures
   */
  async bulkUpdateUserStatus(userIds: string[], status: UserStatus, workspaceId: string): Promise<BulkStatusUpdateResult> {
    const result: BulkStatusUpdateResult = {
      successful: [],
      failed: [],
      userIdsWithUnrevokedCertificates: []
    };

    // Split into batches of 10
    const batches = this.createBatches(userIds, 10);
    logger.info(`[bulkUpdateUserStatus] Processing ${userIds.length} users in ${batches.length} batches`);

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const batchNumber = i + 1;

      logger.info(`[bulkUpdateUserStatus] Processing batch ${batchNumber}/${batches.length} with ${batch.length} users`);

      try {
        // Step 1: Verify all users in batch exist AND belong to the caller's
        // workspace. Scoping the existence check here is the security gate: any id
        // outside this workspace (or nonexistent) lands in missingUserIds and fails
        // the batch, so no cross-tenant user is ever mutated below.
        const existingUsers = await this.prisma.user.findMany({
          where: { id: { in: batch }, workspaceId },
          select: { id: true, email: true, orgMemberId: true }
        });

        const existingUserIds = new Set(existingUsers.map(u => u.id));
        const missingUserIds = batch.filter(id => !existingUserIds.has(id));

        if (missingUserIds.length > 0) {
          // Fail entire batch if any user doesn't exist
          const errorMsg = `Batch failed: Users not found: ${missingUserIds.join(', ')}`;
          logger.error(`[bulkUpdateUserStatus] ${errorMsg}`);

          for (const userId of batch) {
            result.failed.push({
              userId,
              error: missingUserIds.includes(userId)
                ? 'User not found'
                : `Batch failed due to missing users: ${missingUserIds.join(', ')}`
            });
          }
          continue; // Move to next batch
        }

        // Capture group membership BEFORE the transaction: deactivation deletes the
        // user_group_mappings rows below, and those pairs are the only record of which
        // groups' open tickets need handing off. Read after the delete and there is
        // nothing left to schedule.
        const membershipsToHandOff =
          status === UserStatus.INACTIVE
            ? await this.prisma.userGroupMapping.findMany({
                where: { userId: { in: batch } },
                select: { userId: true, userGroupId: true },
              })
            : [];

        // Step 2: All users exist, perform batch update in transaction
        await bulkUpdateUserStatusTx(this, batch, workspaceId, status);

        // Hand off the departed members' open tickets. Scheduled post-commit so the
        // queue processor reads committed rows: by the time it runs, the mappings above
        // are gone, so the departing user is already out of every candidate pool and
        // cannot be picked as their own replacement.
        //
        // Deliberately not gated on userGroup.reassignOnUnavailable, unlike the member
        // pause flow. That flag governs a temporary absence, where holding a member's
        // tickets for their return is reasonable. A departure is permanent, so leaving
        // open tickets on an account that will never act on them is never correct.
        for (const { userId, userGroupId } of membershipsToHandOff) {
          try {
            await ticketReassignmentQueue.scheduleReassignment(userId, userGroupId);
          } catch (error) {
            // Best-effort: a scheduling failure must not fail the deactivation itself,
            // which has already committed.
            logger.error(
              `[bulkUpdateUserStatus] Failed to schedule ticket reassignment for user ${userId} in group ${userGroupId}:`,
              error
            );
          }
        }
        for (const userGroupId of new Set(membershipsToHandOff.map(m => m.userGroupId))) {
          requestGroupDrain(userGroupId, workspaceId, 'members removed');
        }
        if (status === UserStatus.INACTIVE) {
          // Close the departed members' open sockets on every pod. Best-effort: the deactivation has
          // already committed.
          try {
            await redisService.broadcastUserDisconnect(batch);
          } catch (error) {
            logger.error('[bulkUpdateUserStatus] Failed to broadcast socket disconnect:', error);
          }
          await Promise.all(existingUsers.map(user => this.endWorkspaceAccess(user.id, user.orgMemberId, workspaceId)));
        }

        // The status change is committed by now, so a failed mTLS call does not fail it. The mTLS service also polls
        // for deactivated users.
        await Promise.all(existingUsers.map(async u => {
          let synced = false;
          try {
            // mTLS certificates are per email, not per workspace: revoke only when no workspace keeps the user active.
            if (status === UserStatus.INACTIVE && !(await emailHasOnlyRemovedUserRows(u.email))) return;
            synced = status === UserStatus.ACTIVE
              ? await mtlsCertificateService.reactivateUser(u.email)
              : await mtlsCertificateService.deactivateUser(u.email);
            if (!synced) logger.error(`[bulkUpdateUserStatus] mTLS service not updated to ${status} for user ${u.id}`);
          } catch (error) {
            logger.error(`[bulkUpdateUserStatus] mTLS service not updated to ${status} for user ${u.id}`, error);
          }
          if (!synced && status === UserStatus.INACTIVE) result.userIdsWithUnrevokedCertificates.push(u.id);
        }));

        result.successful.push(...batch);

        logger.info(`[bulkUpdateUserStatus] Batch ${batchNumber} completed successfully: ${batch.length} users updated${membershipsToHandOff.length ? `; queued reassignment for ${membershipsToHandOff.length} membership(s)` : ''}`);

      } catch (error) {
        // Transaction failed - fail entire batch
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        logger.error(`[bulkUpdateUserStatus] Batch ${batchNumber} failed:`, error);

        for (const userId of batch) {
          result.failed.push({ userId, error: `Batch failed: ${errorMessage}` });
        }
      }

      // Step 3: Delay 1 minute before next batch (except after last batch)
      if (i < batches.length - 1) {
        logger.info(`[bulkUpdateUserStatus] Waiting 1 minute before next batch...`);
        await this.sleep(60000);
      }
    }

    logger.info(`[bulkUpdateUserStatus] Completed: ${result.successful.length} successful, ${result.failed.length} failed`);
    return result;
  }

  /**
   * After a user is deactivated in `workspaceId` (committed above): their logins to that workspace, the transit
   * keys registered under them and their open canvases, and, when this was the member's last active workspace,
   * every session (refresh token, every device, push tokens) and their Claw devices. Each step is best-effort: a
   * failure is logged and never undoes the deactivation.
   */
  private async endWorkspaceAccess(userId: string, orgMemberId: string, workspaceId: string): Promise<void> {
    const reason = AuthSessionRevokeReason.ACCOUNT_DEACTIVATED;
    const steps: Array<{ name: string; run: () => Promise<unknown> }> = [
      { name: 'workspaceLogins', run: () => authSessionService.revokeWorkspaceForOrgMember(orgMemberId, workspaceId, reason) },
      {
        // Sessions and Claw devices belong to the person, not the workspace: they end with the last workspace.
        name: 'personAccess',
        run: async () => {
          if (await orgMemberActiveElsewhereQuery(orgMemberId, workspaceId)) return;
          const ended = await Promise.allSettled([authSessionService.revokeAllForOrgMember(orgMemberId, reason), revokeClawDevices({ id: userId, memberId: orgMemberId }, workspaceId)]);
          const failed = ended.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failed) throw failed.reason;
        },
      },
    ];
    const results = await Promise.allSettled(steps.map(step => step.run()));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        logger.error(`[bulkUpdateUserStatus] Ending workspace access failed: ${steps[index].name}`, {
          userId,
          workspaceId,
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
      }
    });
  }

}

export const userActivationService = UserActivationService.getInstance();

