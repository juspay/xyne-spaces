import { api } from '@xyne/shared';
import type { UserStatus } from '@xyne/shared';
import { ContractError, controller, type Reply } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { userActivationService } from '@/services/userActivationService';
import { logger } from '@/utils/logger';

/** Bulk activate / deactivate users (UserActivationController before), in the caller's workspace only. */

type UpdateInput = { body: { userIds: string[]; status: string }; user: AuthenticatedUser | undefined };

/**
 * 200 when every user was updated, 207 when some were, 422 when none were; the body always says
 * which succeeded and which failed.
 */
async function updateUserStatuses(input: UpdateInput, reply: Reply) {
  try {
    const { userIds, status } = input.body;
    // A USERS admin may change users of their own workspace only.
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized', message: 'No workspace in session' });
    const result = await userActivationService.bulkUpdateUserStatus(userIds, status as UserStatus, workspaceId);
    const successfulCount = result.successful.length;
    const failedCount = result.failed.length;
    if (failedCount === 0) {
      reply.status(200);
      return { success: true, message: `Successfully updated ${successfulCount} user(s) to ${status}`, ...result };
    }
    if (successfulCount === 0) {
      reply.status(422);
      return { success: false, message: `Failed to update all ${userIds.length} user(s)`, ...result };
    }
    reply.status(207);
    return {
      success: true,
      message: `Partially updated users: ${successfulCount} succeeded, ${failedCount} failed`,
      ...result,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in bulkUpdateUserStatus:', error);
    throw new ContractError(500, { error: 'Internal Server Error', message: 'An error occurred while updating user statuses' });
  }
}

/** POST /user-activation */
export const bulkUpdateUserStatus = controller(api.userActivation.update, updateUserStatuses);

/** POST /migration/user-activation: the same, where migration routes are on. */
export const migrationBulkUpdateUserStatus = controller(api.migration.userActivation.update, updateUserStatuses);
