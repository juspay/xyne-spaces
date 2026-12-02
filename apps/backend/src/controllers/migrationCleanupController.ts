import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import {
  deleteOrphanConversations,
  findInactiveUsers,
  countStaleUserRows,
  deleteStaleUserRows,
} from '@/bypassAcl/migrationServices';

const BATCH_SIZE = 50;
const BATCH_GAP_MS = 3_000; // 3 seconds between batches


export class MigrationCleanupController {
  /**
   * DELETE /api/migration/cleanup/orphan-conversations
   * Deletes conversations with initialMessageId = 'temp' (orphaned from failed migrations).
   * Body: { channelId?: string } — omit to delete across ALL channels (use with caution).
   * Deletes in batches of 50 with a 10s gap between batches.
   */
  static cleanupOrphanConversations = controller(api.migration.cleanup.orphanConversations, async ({ body }) => {
    try {
      const { channelId } = body as { channelId?: string };

      // Skip orphans that carry a ticket: Ticket.conversation is a required app-level relation,
      // so deleting them would throw P2014 and stall the batch loop on the same rows.
      const where = channelId
        ? { initialMessageId: 'temp', channelId, tickets: { none: {} } }
        : { initialMessageId: 'temp', tickets: { none: {} } };

      // Batched deletion runs in the background; the answer goes out at once.
      deleteOrphanConversations(where, channelId).catch(error => {
        logger.error('[MigrationCleanupController] Batch deletion failed', { error });
      });

      return {
        success: true as const,
        message: `Deletion started in batches of ${BATCH_SIZE} with ${BATCH_GAP_MS / 1000}s gap (~${BATCH_SIZE}/sec). Check server logs for progress.`,
        channelId: channelId ?? 'ALL',
      };
    } catch (error) {
      logger.error('[MigrationCleanupController] cleanupOrphanConversations failed', { error });
      throw new ContractError(500, { error: 'Failed to cleanup orphan conversations' });
    }
  });

  /**
   * POST /api/migration/cleanup/deactivated-user-group-memberships
   *
   * Backfill for users deactivated before the activation endpoint started
   * cleaning up group membership inline. Removes every INACTIVE user from all
   * user groups by deleting their rows from user_group_mappings,
   * user_assignment_states and user_expertise_mappings. The assignment engine
   * builds its candidate pool from user_group_mappings, so this takes stale
   * deactivated users out of all auto-assignment routing.
   *
   * Body: { dryRun?: boolean, workspaceId?: string }
   *  - dryRun (default true): only returns a per-workspace count of stale rows;
   *    deletes nothing.
   *  - workspaceId: optional scope; omit to run across ALL workspaces.
   *
   * user_workload_mappings is intentionally NOT touched — it is upsert-written
   * and self-heals from live ticket counts.
   */
  static cleanupDeactivatedUserGroupMemberships = controller(api.migration.cleanup.deactivatedUserGroupMemberships, async ({ body }) => {
    try {
      const { dryRun = true, workspaceId } = body as { dryRun?: boolean; workspaceId?: string };

      // All INACTIVE users (optionally scoped to a workspace). We carry workspaceId
      // so we can roll the per-table counts up by workspace in code.
      const inactiveUsers = await findInactiveUsers(workspaceId);
      const inactiveUserIds = inactiveUsers.map(u => u.id);
      const workspaceByUser = new Map(inactiveUsers.map(u => [u.id, u.workspaceId]));

      // Per-workspace accumulator
      const workspaceStats = new Map<string, {
        workspaceId: string;
        deactivatedUsers: number;
        userGroupMappings: number;
        userAssignmentStates: number;
        userExpertiseMappings: number;
      }>();
      const ensureWorkspace = (ws: string) => {
        let stat = workspaceStats.get(ws);
        if (!stat) {
          stat = { workspaceId: ws, deactivatedUsers: 0, userGroupMappings: 0, userAssignmentStates: 0, userExpertiseMappings: 0 };
          workspaceStats.set(ws, stat);
        }
        return stat;
      };
      for (const u of inactiveUsers) ensureWorkspace(u.workspaceId).deactivatedUsers++;

      // Count stale rows per user across the three tables, then roll up by workspace.
      if (inactiveUserIds.length > 0) {
        const [groupMappingCounts, assignmentStateCounts, expertiseMappingCounts] = await countStaleUserRows(inactiveUserIds);
        for (const g of groupMappingCounts) {
          const ws = workspaceByUser.get(g.userId);
          if (ws) ensureWorkspace(ws).userGroupMappings += g._count._all;
        }
        for (const g of assignmentStateCounts) {
          const ws = workspaceByUser.get(g.userId);
          if (ws) ensureWorkspace(ws).userAssignmentStates += g._count._all;
        }
        for (const g of expertiseMappingCounts) {
          const ws = workspaceByUser.get(g.userId);
          if (ws) ensureWorkspace(ws).userExpertiseMappings += g._count._all;
        }
      }

      const perWorkspace = Array.from(workspaceStats.values())
        .filter(w => w.userGroupMappings + w.userAssignmentStates + w.userExpertiseMappings > 0)
        .sort((a, b) => b.userGroupMappings - a.userGroupMappings);

      const totals = perWorkspace.reduce(
        (acc, w) => ({
          userGroupMappings: acc.userGroupMappings + w.userGroupMappings,
          userAssignmentStates: acc.userAssignmentStates + w.userAssignmentStates,
          userExpertiseMappings: acc.userExpertiseMappings + w.userExpertiseMappings,
        }),
        { userGroupMappings: 0, userAssignmentStates: 0, userExpertiseMappings: 0 },
      );

      if (dryRun) {
        logger.info('[MigrationCleanupController] Deactivated-user cleanup DRY RUN', {
          workspaceId: workspaceId ?? 'ALL',
          totals,
        });
        return { success: true as const, dryRun: true as const, workspaceId: workspaceId ?? 'ALL', totals, perWorkspace };
      }

      // Execute: respond immediately, then delete in the background. Deletes run
      // in batches of users to keep IN clauses bounded. Progress and the final
      // totals are written to the logs.
      deleteStaleUserRows(inactiveUserIds, workspaceId).catch(error => {
        logger.error('[MigrationCleanupController] Deactivated-user cleanup failed', {
          workspaceId: workspaceId ?? 'ALL',
          error,
        });
      });

      return {
        success: true as const,
        dryRun: false as const,
        started: true as const,
        message: 'Cleanup started in the background. Check server logs for progress.',
        workspaceId: workspaceId ?? 'ALL',
        deactivatedUsers: inactiveUserIds.length,
        totals,
      };
    } catch (error) {
      logger.error('[MigrationCleanupController] cleanupDeactivatedUserGroupMemberships failed', { error });
      throw new ContractError(500, { error: 'Failed to cleanup deactivated user group memberships' });
    }
  });
}
