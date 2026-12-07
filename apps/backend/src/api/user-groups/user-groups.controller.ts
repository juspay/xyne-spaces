import { api } from '@xyne/shared';
import { UserGroupValidationError } from '@/bypassAcl/transactions/userGroups';
import { UserGroupRepository } from '@/database/repositories/userGroups';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

/** Creating a user group (UserGroupController before). */

const userGroupRepository = new UserGroupRepository();

/** POST /user-groups: answers 201. Users and roles must be in the caller's workspace. */
export const createUserGroup = controller(api.userGroups.create, async (input, reply) => {
    reply.status(201);
  try {
    const { name, alias, description, metadata, userIds, userRoleUpdates } = input.body;
    return await userGroupRepository.createWithUsers(
      {
        name,
        alias: alias || null,
        description,
        metadata: metadata as never,
        userIds: userIds && userIds.length > 0 ? userIds : undefined,
        userRoleUpdates: userRoleUpdates && Object.keys(userRoleUpdates).length > 0 ? userRoleUpdates : undefined,
        workspace: { connect: { id: input.user!.workspaceId! } },
      },
      input.user?.id,
    );
  } catch (error) {
    logger.error('Error creating user group:', error);
    // Users/roles outside the caller's workspace
    if (error instanceof UserGroupValidationError) throw new ContractError(400, { error: error.message });
    const err = error as { message?: string; code?: string; meta?: { target?: string[] | string } };
    if (err.message?.includes('alias')) throw new ContractError(400, { error: err.message });
    // Prisma unique constraint (duplicate name or alias)
    if (err.code === 'P2002') {
      throw new ContractError(400, { error: err.meta?.target?.includes('alias') ? 'Group alias is already taken' : 'A group with this name already exists' });
    }
    throw new ContractError(500, { error: 'Internal server error' });
  }
});
