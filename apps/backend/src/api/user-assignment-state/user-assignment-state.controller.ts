import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { userAssignmentStateService } from '@/services/userAssignmentStateService';
import { logger } from '@/utils/logger';

/** The caller's own availability for ticket assignment (UserAssignmentStateController before). */

/**
 * POST /user-assignment-state/toggle: `isUnavailable: true` sets the caller unavailable until
 * `unavailableUntil` (epoch ms, in the future); otherwise restores them (from the Redis backup).
 */
export const toggleAssignmentAvailability = controller(api.userAssignmentState.toggle, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    const { isUnavailable, unavailableUntil, reassignExistingTickets = false } = input.body;
    if (isUnavailable === true) {
      if (typeof reassignExistingTickets !== 'boolean') throw new ContractError(400, { error: 'reassignExistingTickets must be a boolean.' });
      if (!unavailableUntil) throw new ContractError(400, { error: 'Please select a time.' });
      const until = parseInt(String(unavailableUntil), 10);
      if (isNaN(until)) throw new ContractError(400, { error: 'Please enter a valid value.' });
      if (until <= Date.now()) throw new ContractError(400, { error: 'Please select a future time.' });
      const userGroupIds = await userAssignmentStateService.setUnavailableForAssignment(userId, until, reassignExistingTickets);
      logger.info(
        `👤 [ASSIGNMENT-STATE-API] User ${userId} set unavailable for assignment until ${new Date(until).toISOString()}${reassignExistingTickets ? ' with existing-ticket reassignment requested' : ''}`,
      );
      return {
        success: true as const,
        message: 'User set as unavailable for assignment',
        unavailableUntil: until,
        reassignExistingTickets,
        userGroupIds,
        groupCount: userGroupIds.length,
      };
    }
    const userGroupIds = await userAssignmentStateService.setAvailableForAssignment(userId);
    logger.info(`👤 [ASSIGNMENT-STATE-API] User ${userId} set available for assignment in ${userGroupIds.length} group(s)`);
    return { success: true as const, message: 'User set as available for assignment', userGroupIds, groupCount: userGroupIds.length };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('❌ [ASSIGNMENT-STATE-API] Error toggling assignment availability:', error);
    throw new ContractError(500, { error: 'Failed to toggle assignment availability' });
  }
});
