import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { UserGroupValidationError } from '@/bypassAcl/transactions/userGroups';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { UserGroupRepository } from '@/database/repositories/userGroups';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { listAutoAssignQueue } from '@/services/assignmentDrainService';
import { logger } from '@/utils/logger';

/** Creating a user group (UserGroupController before). */

const userGroupRepository = new UserGroupRepository();
const prisma = DatabaseClient.getInstance();

/** POST /user-groups: answers 201. Users and roles must be in the caller's workspace. */
export const createUserGroup = controller(api.userGroups.create, { checks: { userGroups: resourceAccess('USER-GROUPS', AccessType.ADMIN) } }, async (input, reply) => {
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

export const userGroupAssignmentQueue = controller(api.userGroups.assignmentQueue, async (input) => {
  const userId = input.user?.id;
  const workspaceId = input.user?.workspaceId;
  if (!userId || !workspaceId) throw new ContractError(401, { error: 'User not authenticated' });
  const userGroup = await prisma.userGroup.findFirst({
    where: { id: input.params.userGroupId, workspaceId },
    select: { id: true, createdBy: true },
  });
  if (!userGroup) throw new ContractError(404, { error: 'User group not found' });
  if (userGroup.createdBy !== userId) {
    const resource = await prisma.resource.findUnique({ where: { name: 'USER-GROUPS' } });
    if (!resource || !(await repositories.resourceAccess.hasAccess(userId, resource.id, AccessType.WRITE))) {
      throw new ContractError(403, { error: 'Forbidden' });
    }
  }
  return listAutoAssignQueue(userGroup.id, 50);
});
