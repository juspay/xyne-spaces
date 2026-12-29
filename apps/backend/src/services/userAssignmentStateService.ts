import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { assignmentReactivationQueue } from '@/queues/assignmentReactivationQueue';
import { ticketReassignmentQueue } from '@/queues/ticketReassignmentQueue';
import { requestGroupDrain } from '@/queues/assignmentDrainQueue';
import { redisService } from './redisService';
import { activityService } from '@/services/activity/activityService';
import { notificationService } from '@/services/notificationService';
import {
  ActivityClassification,
  ASSIGNMENT_AVAILABILITY_AUDIT_FIELD,
  ASSIGNMENT_AVAILABILITY_LABELS,
  AuditAction,
  AuditEntityType,
  isAssignmentOfflineUntil,
  type AssignmentAvailability,
} from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';
import type { UpdateUserPresenceInput } from '@/types/database';

export class UserAssignmentStateService {
  private readonly prisma = DatabaseClient.getInstance();

  /**
   * The groups a user has an assignment state in: the rows the assignment engine reads.
   * Read here rather than from userGroupMapping, which a guest's ACL hides entirely.
   * @param userId - User ID
   */
  async getUserGroupIds(userId: string): Promise<string[]> {
    try {
      const states = await this.prisma.userAssignmentState.findMany({
        where: { userId },
        select: { userGroupId: true },
      });
      return states.map((s) => s.userGroupId);
    } catch (error) {
      logger.error(`❌ [ASSIGNMENT-STATE] Error getting user group IDs:`, error);
      throw error;
    }
  }

  /**
   * Set user as unavailable for assignment (toggle ON)
   * Stores current state in Redis, sets all groups to inactive, and schedules restoration
   * @param userId - User ID
   * @param unavailableUntil - Timestamp when user will be available again
   * @param reassignExistingTickets - Whether to hand off current open tickets for this pause
   */
  async setUnavailableForAssignment(
    userId: string,
    unavailableUntil: number,
    reassignExistingTickets = false
  ): Promise<string[]> {
    try {
      // Get all user groups the user belongs to
      const userGroupIds = await this.getUserGroupIds(userId);

      if (userGroupIds.length === 0) {
        logger.warn(`⚠️ [ASSIGNMENT-STATE] User ${userId} does not belong to any user groups`);
        return [];
      }

      // Get current assignment states for all groups
      const currentStates = await this.prisma.userAssignmentState.findMany({
        where: {
          userId,
          userGroupId: { in: userGroupIds },
        },
      });

      // Build state backup: only store groups where onCall === true OR isActiveForAssignment === true
      const stateBackup: Record<string, { onCall: boolean; isActiveForAssignment: boolean }> = {};

      for (const state of currentStates) {
        if (state.onCall || state.isActiveForAssignment) {
          stateBackup[state.userGroupId] = {
            onCall: state.onCall,
            isActiveForAssignment: state.isActiveForAssignment,
          };
        }
      }

      // Switching between Break and Offline pauses an already paused user, whose groups are all
      // inactive now. Keep the backup taken at the first pause so resuming restores the real state.
      // A Break whose end time passed still counts until the restore runs (it clears the column),
      // or picking Offline in that gap would overwrite the backup with every group switched off.
      const [existingBackup, pausedUser] = await Promise.all([
        redisService.getAssignmentStateBackup(userId),
        this.prisma.user.findUnique({ where: { id: userId }, select: { assignmentUnavailableUntil: true } }),
      ]);
      const alreadyPaused = pausedUser?.assignmentUnavailableUntil != null;
      if (!(alreadyPaused && existingBackup)) {
        // Store backup in Redis (even if empty - we'll check on restore)
        await redisService.storeAssignmentStateBackup(userId, stateBackup);
      }

      // Set all groups to inactive (onCall = false, isActiveForAssignment = false)
      // Only update if record exists - if no record exists, user won't get assignments anyway
      // (assignment engine treats missing records as inactive)
      await this.prisma.userAssignmentState.updateMany({
        where: {
          userId,
          userGroupId: { in: userGroupIds },
        },
        data: {
          isActiveForAssignment: false,
          onCall: false,
          updatedAt: new Date(),
        },
      });

      // Update UserPresence with assignmentUnavailableUntil
      // UserPresence should already exist (created during login via ensureUserPresence)
      // users holds the copy the app reads; it is written here too so the pause does not
      // depend on the dashboard's follow-up Zero write (resume clears both).
      await Promise.all([
        this.prisma.userPresence.update({
          where: { userId },
          data: {
            assignmentUnavailableUntil: new Date(unavailableUntil),
            updatedAt: new Date(),
          } as UpdateUserPresenceInput,
        }),
        this.prisma.user.updateMany({
          where: { id: userId },
          data: { assignmentUnavailableUntil: new Date(unavailableUntil) },
        }),
      ]);

      // Offline has no end time: only the user brings themselves back online.
      const isOffline = isAssignmentOfflineUntil(unavailableUntil);
      await this.recordAvailabilityChange(
        userId,
        currentStates,
        this.pausedAs(pausedUser?.assignmentUnavailableUntil),
        isOffline ? 'OFFLINE' : 'BREAK',
      );
      if (isOffline) {
        await assignmentReactivationQueue.cancelReactivation(userId);
      } else {
        // Schedule restoration job (single job per user)
        await assignmentReactivationQueue.scheduleReactivation(userId, unavailableUntil);
      }

      // Pausing always excludes the user from new auto-assignment. Existing tickets are
      // only handed off when the user requests it for this pause and the group's admin
      // configuration permits it.
      // Each group's reassignOnUnavailable is checked by the reassignment job.
      const reassignGroups = reassignExistingTickets ? userGroupIds : [];

      for (const groupId of reassignGroups) {
        try {
          await ticketReassignmentQueue.scheduleReassignment(userId, groupId, { onlyIfGroupAllows: true });
        } catch (error) {
          logger.error(
            `❌ [ASSIGNMENT-STATE] Failed to schedule ticket reassignment for user ${userId} in group ${groupId}:`,
            error
          );
        }
      }

      // Notify subscribers (user_group_mappings.isNotified) of all user groups
      await this.notifySubscribersOfPause(userId, userGroupIds, unavailableUntil);

      logger.info(
        `⏸️ [ASSIGNMENT-STATE] User ${userId} set unavailable for assignment in ${userGroupIds.length} group(s) ${isOffline ? 'while offline' : `until ${new Date(unavailableUntil).toISOString()}`}${reassignGroups.length ? `; queued reassignment for ${reassignGroups.length} group(s)` : ''}`
      );

      return userGroupIds;
    } catch (error) {
      logger.error(`❌ [ASSIGNMENT-STATE] Error setting user unavailable:`, error);
      throw error;
    }
  }

  /**
   * Hand off a member's open tickets in one group after an admin deactivates them.
   * Called from assignmentConfig.batchUpdate's post-commit hook, so every lookup here
   * reads committed rows. Same policy as the member pause flow: the group must allow it,
   * and the member must already be inactive for assignment.
   * @param userId - Member being deactivated
   * @param userGroupId - Group whose open tickets should be handed off
   * @param workspaceId - Caller's workspace, used to scope the group lookup
   */
  async reassignMemberTicketsInGroup(
    userId: string,
    userGroupId: string,
    workspaceId: string
  ): Promise<{ scheduled: boolean; reason?: string }> {
    try {
      const group = await this.prisma.userGroup.findFirst({
        where: { id: userGroupId, workspaceId },
        select: { id: true, reassignOnUnavailable: true },
      });

      if (!group) {
        return { scheduled: false, reason: 'GROUP_NOT_FOUND' };
      }

      if ((group.reassignOnUnavailable ?? false) !== true) {
        return { scheduled: false, reason: 'REASSIGNMENT_NOT_ALLOWED' };
      }

      const membership = await this.prisma.userGroupMapping.findFirst({
        where: { userId, userGroupId },
        select: { id: true },
      });

      if (!membership) {
        return { scheduled: false, reason: 'NOT_A_GROUP_MEMBER' };
      }

      // Only hand off for a member who has actually stopped taking new work, so the
      // method cannot redistribute an active member's tickets. A missing row counts as
      // inactive - the assignment engine treats it that way.
      const state = await this.prisma.userAssignmentState.findFirst({
        where: { userId, userGroupId },
        select: { isActiveForAssignment: true },
      });

      if (state?.isActiveForAssignment === true) {
        return { scheduled: false, reason: 'MEMBER_STILL_ACTIVE' };
      }

      await ticketReassignmentQueue.scheduleReassignment(userId, userGroupId);

      logger.info(
        `⏳ [ASSIGNMENT-STATE] Admin-initiated reassignment queued for user ${userId} in group ${userGroupId}`
      );

      return { scheduled: true };
    } catch (error) {
      logger.error(`❌ [ASSIGNMENT-STATE] Error scheduling admin reassignment:`, error);
      throw error;
    }
  }

  /**
   * Set user as available for assignment (toggle OFF) when user manually removed the unavailability status
   * Restores original states from Redis backup, respecting manual overrides
   * @param userId - User ID
   */
  async setAvailableForAssignment(userId: string): Promise<string[]> {
    try {
      // Get all user groups the user belongs to
      const userGroupIds = await this.getUserGroupIds(userId);

      if (userGroupIds.length === 0) {
        logger.warn(`⚠️ [ASSIGNMENT-STATE] User ${userId} does not belong to any user groups`);
        return [];
      }

      // Get Redis backup
      const stateBackup = await redisService.getAssignmentStateBackup(userId);

      // Get current states (to check for manual overrides)
      const currentStates = await this.prisma.userAssignmentState.findMany({
        where: {
          userId,
          userGroupId: { in: userGroupIds },
        },
      });

      const currentStateMap = new Map(
        currentStates.map((s) => [
          s.userGroupId,
          { onCall: s.onCall, isActiveForAssignment: s.isActiveForAssignment },
        ])
      );

      // Denormalized tenant key for any newly-created state rows. Resolve each
      // group's workspace directly from the UserGroup: reactivation runs in a
      // background worker with no ambient tenant context, so getContextOrNull()
      // would be null here (and a user can belong to groups in different
      // workspaces, so a single ambient workspaceId would be wrong anyway).
      const groups = await this.prisma.userGroup.findMany({
        where: { id: { in: userGroupIds } },
        select: { id: true, workspaceId: true },
      });
      const groupWorkspaceMap = new Map(groups.map(g => [g.id, g.workspaceId]));

      // Restore states from Redis backup.
      // - Only groups with active state (onCall or isActiveForAssignment) are stored in backup.
      // - If current state is active (manual override), keep it and skip backup restoration.
      // - Otherwise, restore from backup if available.
      const restorePromises = userGroupIds.map((userGroupId) => {
        const backup = stateBackup?.[userGroupId];
        const current = currentStateMap.get(userGroupId);

        const hasManualOverride = current?.onCall || current?.isActiveForAssignment;

        if (hasManualOverride) {
          return Promise.resolve(null);
        }

        if (backup) {
          const restoredOnCall = backup.onCall;
          const restoredIsActiveForAssignment = Boolean(
            restoredOnCall || backup.isActiveForAssignment
          );

          if (current) {
            return this.prisma.userAssignmentState.update({
              where: {
                userId_userGroupId: {
                  userId,
                  userGroupId,
                },
              },
              data: {
                onCall: restoredOnCall,
                isActiveForAssignment: restoredIsActiveForAssignment,
                updatedAt: new Date(),
              },
            });
          } else {
            const groupWorkspaceId = groupWorkspaceMap.get(userGroupId);
            if (!groupWorkspaceId) {
              logger.warn(
                `⚠️ [ASSIGNMENT-STATE] No workspace found for user group ${userGroupId}; skipping state creation`
              );
              return Promise.resolve(null);
            }
            return this.prisma.userAssignmentState.create({
              data: {
                workspaceId: groupWorkspaceId,
                userId,
                userGroupId,
                onCall: restoredOnCall,
                isActiveForAssignment: restoredIsActiveForAssignment,
                createdBy: userId,
              },
            });
          }
        }

        return Promise.resolve(null);
      });

      const restoreResults = await Promise.all(restorePromises);
      const restoredCount = restoreResults.filter(Boolean).length;
      // An empty backup is the normal record for someone already inactive in every group
      // when they paused — pausing stores `{}` for them. Only a null backup is missing, so
      // only that is ambiguous. Treating `{}` as missing left those members paused forever.
      const hadBackup = stateBackup !== null;
      const anyCurrentlyActive = [...currentStateMap.values()].some(
        s => s.onCall || s.isActiveForAssignment,
      );

      if (restoredCount === 0 && !hadBackup && !anyCurrentlyActive) {
        logger.warn(
          `⚠️ [ASSIGNMENT-STATE] No state backup and no active group for user ${userId}; leaving pause marker intact (cannot tell a lost backup from an admin deactivation)`,
        );
        return [];
      }

      const pausedUser = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { assignmentUnavailableUntil: true },
      });

      // Clear the pause marker in BOTH places. The Zero presence mutator dual-writes it to
      // users and user_presence, so clearing only user_presence leaves a stale timestamp on
      // users forever.
      await Promise.all([
        this.prisma.userPresence.updateMany({
          where: { userId },
          data: {
            assignmentUnavailableUntil: null,
            updatedAt: new Date(),
          } as UpdateUserPresenceInput,
        }),
        this.prisma.user.updateMany({
          where: { id: userId },
          data: { assignmentUnavailableUntil: null },
        }),
      ]);

      await this.recordAvailabilityChange(
        userId,
        currentStates,
        this.pausedAs(pausedUser?.assignmentUnavailableUntil),
        'ONLINE',
      );

      // Cancel any scheduled restoration job
      await assignmentReactivationQueue.cancelReactivation(userId);

      // Delete Redis backup
      await redisService.deleteAssignmentStateBackup(userId);

      // Notify subscribers (user_group_mappings.isNotified) that user is available again
      await this.notifySubscribersOfResume(userId, userGroupIds);

      for (const userGroupId of userGroupIds) {
        requestGroupDrain(userGroupId, groupWorkspaceMap.get(userGroupId)!, 'unpause');
      }

      logger.info(
        `▶️ [ASSIGNMENT-STATE] User ${userId} set available for assignment in ${userGroupIds.length} group(s)`
      );
      return userGroupIds;
    } catch (error) {
      logger.error(`❌ [ASSIGNMENT-STATE] Error setting user available:`, error);
      throw error;
    }
  }

  /** Break or Offline while the pause marker is set (a Break keeps it until the restore runs). */
  private pausedAs(until: Date | null | undefined): AssignmentAvailability {
    if (!until) return 'ONLINE';
    return isAssignmentOfflineUntil(until.getTime()) ? 'OFFLINE' : 'BREAK';
  }

  /**
   * Writes the member's move between Online, Break and Offline to each group's audit log. The
   * audited isActiveForAssignment flip gives the time; this entry says which kind of pause it was.
   */
  private async recordAvailabilityChange(
    userId: string,
    states: Array<{ id: string; userGroupId: string; workspaceId: string }>,
    from: AssignmentAvailability,
    to: AssignmentAvailability,
  ): Promise<void> {
    if (from === to || states.length === 0) return;
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });
      const targetName = user?.name || user?.email || userId;
      await Promise.all(
        states.map((state) =>
          this.prisma.auditLog.create({
            data: {
              id: uuidv4(),
              workspaceId: state.workspaceId,
              actorUserId: userId,
              entityType: AuditEntityType.USER_GROUP_ASSIGNMENT_CONFIG,
              entityId: state.userGroupId,
              changes: {
                create: [
                  {
                    id: uuidv4(),
                    workspaceId: state.workspaceId,
                    action: AuditAction.UPDATE,
                    tableName: 'user_assignment_states',
                    recordId: state.id,
                    targetName,
                    field: ASSIGNMENT_AVAILABILITY_AUDIT_FIELD,
                    oldValue: ASSIGNMENT_AVAILABILITY_LABELS[from],
                    newValue: ASSIGNMENT_AVAILABILITY_LABELS[to],
                  },
                ],
              },
            },
          }),
        ),
      );
    } catch (error) {
      // The pause itself already happened: a missing audit entry must not undo it.
      logger.error(`❌ [ASSIGNMENT-STATE] Error recording availability change for user ${userId}:`, error);
    }
  }

  /**
   * Get all subscribers for given user groups — members with
   * user_group_mappings.isNotified = true. Replaces the pre-role-framework
   * `getManagersForUserGroups` (responsibility === MANAGER), which was removed
   * when responsibility moved to the roles table.
   * @param userGroupIds - Array of user group IDs
   * @returns Array of unique subscriber user IDs
   */
  private async getSubscribersForUserGroups(userGroupIds: string[]): Promise<string[]> {
    if (userGroupIds.length === 0) return [];

    try {
      const subscriberMappings = await this.prisma.userGroupMapping.findMany({
        where: {
          userGroupId: { in: userGroupIds },
          isNotified: true,
        },
        select: { userId: true },
      });

      return [...new Set(subscriberMappings.map((m) => m.userId))];
    } catch (error) {
      logger.error(`❌ [ASSIGNMENT-STATE] Error getting subscribers for user groups:`, error);
      return [];
    }
  }

  /**
   * Notify subscribers when a user pauses from ticket assignment: an
   * Activities-tab entry (matching AssignmentPauseActivity's expected shape)
   * plus a desktop/mobile push via notificationService.
   * @param userId - User ID who paused
   * @param userGroupIds - User groups the user belongs to
   * @param unavailableUntil - Timestamp when user will be available again
   */
  private async notifySubscribersOfPause(
    userId: string,
    userGroupIds: string[],
    unavailableUntil: number
  ): Promise<void> {
    try {
      const subscriberIds = await this.getSubscribersForUserGroups(userGroupIds);

      if (subscriberIds.length === 0) {
        logger.debug(`ℹ️ [ASSIGNMENT-STATE] No subscribers found for user groups: ${userGroupIds.join(', ')}`);
        return;
      }

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, workspaceId: true },
      });

      const userName = user?.name || user?.email || 'A team member';
      const pauseLabel = isAssignmentOfflineUntil(unavailableUntil)
        ? 'while offline'
        : `until ${new Date(unavailableUntil).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}`;

      const recipientIds = subscriberIds.filter((subscriberId) => subscriberId !== userId); // Don't notify the user themselves

      const activities = recipientIds.map((subscriberId) => ({
        id: uuidv4(),
        userId: subscriberId,
        actorAction: 'paused_from_assignment',
        actionSource: 'assignment',
        actionSourceId: userId,
        actorId: userId,
        classification: ActivityClassification.FYI,
      }));

      if (activities.length > 0) {
        await activityService.createActivities(activities);
        logger.info(
          `📢 [ASSIGNMENT-STATE] Notified ${activities.length} subscriber(s) that ${userName} paused from ticket assignment ${pauseLabel}`
        );
      }

      if (user?.workspaceId) {
        await notificationService.sendAssignmentPauseNotification(
          userId,
          userName,
          user.workspaceId,
          recipientIds,
          unavailableUntil,
        );
      }
    } catch (error) {
      // Don't throw - notification failure shouldn't break the pause action
      logger.error(`❌ [ASSIGNMENT-STATE] Error notifying subscribers of pause:`, error);
    }
  }

  /**
   * Notify subscribers when a user resumes from ticket assignment: an
   * Activities-tab entry plus a desktop/mobile push via notificationService.
   * @param userId - User ID who resumed
   * @param userGroupIds - User group IDs the user belongs to
   */
  private async notifySubscribersOfResume(
    userId: string,
    userGroupIds: string[]
  ): Promise<void> {
    try {
      const subscriberIds = await this.getSubscribersForUserGroups(userGroupIds);

      if (subscriberIds.length === 0) {
        logger.debug(`ℹ️ [ASSIGNMENT-STATE] No subscribers found for user groups: ${userGroupIds.join(', ')}`);
        return;
      }

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, workspaceId: true },
      });

      const userName = user?.name || user?.email || 'A team member';
      const recipientIds = subscriberIds.filter((subscriberId) => subscriberId !== userId); // Don't notify the user themselves

      const activities = recipientIds.map((subscriberId) => ({
        id: uuidv4(),
        userId: subscriberId,
        actorAction: 'resumed_from_assignment',
        actionSource: 'assignment',
        actionSourceId: userId,
        actorId: userId,
        classification: ActivityClassification.FYI,
      }));

      if (activities.length > 0) {
        await activityService.createActivities(activities);
        logger.info(
          `📢 [ASSIGNMENT-STATE] Notified ${activities.length} subscriber(s) that ${userName} resumed from ticket assignment`
        );
      }

      if (user?.workspaceId) {
        await notificationService.sendAssignmentResumeNotification(
          userId,
          userName,
          user.workspaceId,
          recipientIds,
        );
      }
    } catch (error) {
      // Don't throw - notification failure shouldn't break the resume action
      logger.error(`❌ [ASSIGNMENT-STATE] Error notifying subscribers of resume:`, error);
    }
  }
}

export const userAssignmentStateService = new UserAssignmentStateService();
