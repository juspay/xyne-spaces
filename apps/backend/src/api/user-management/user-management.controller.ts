import { AccessType, OrgRole, WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { UserManagementService } from '@/services/userManagementService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/**
 * User and group access management (UserManagementController before): no req/res, same answers.
 * The workspace-scoped ones (user status, group update/delete/deactivate/reactivate, group
 * membership) are still untyped.
 */

const userManagementService = UserManagementService.getInstance();
type AccessChange = { resourceName?: string; accessType?: string; action?: string };
type ChangeResults = { successful: string[]; failed: { resourceName: string; error: string }[] };

const internalError = () => new ContractError(500, { error: 'Internal server error' });

const ACCESS_RANK: Record<string, number> = {
  [AccessType.READ]: 1,
  [AccessType.WRITE]: 2,
  [AccessType.ADMIN]: 3,
};

/**
 * Privilege-escalation guard for grant/revoke. Holding WRITE on USER-MANAGEMENT lets a caller edit
 * access, but never beyond what they hold themselves: the level required on `resourceName` is the
 * higher of the level being granted/revoked and the level the target currently holds there (so a
 * revoke can't be used to strip an ADMIN either). Workspace/org owners and admins are exempt.
 */
async function canChangeAccess(user: AuthenticatedUser, resourceName: string, requestedLevel: AccessType, targetCurrentLevels: AccessType[]): Promise<boolean> {
  if (user.orgRole === OrgRole.OWNER || user.orgRole === OrgRole.ADMIN || user.role === WorkspaceRole.OWNER || user.role === WorkspaceRole.ADMIN) {
    return true;
  }
  const resource = await DatabaseClient.getInstance().resource.findUnique({ where: { name: resourceName } });
  if (!resource) return true; // the grant/revoke itself reports the unknown resource
  const required = [requestedLevel, ...targetCurrentLevels].reduce((max, l) => (ACCESS_RANK[l] > ACCESS_RANK[max] ? l : max), AccessType.READ);
  return repositories.resourceAccess.hasAccess(user.id, resource.id, required);
}

async function currentLevels(target: { userId: string } | { groupId: string }, resourceName: string): Promise<AccessType[]> {
  const resource = await DatabaseClient.getInstance().resource.findUnique({ where: { name: resourceName } });
  if (!resource) return [];
  const rows =
    'userId' in target
      ? await repositories.resourceAccess.findUserResourceAccess(target.userId, resource.id)
      : await repositories.resourceAccess.findByGroup(target.groupId);
  return rows.filter((r) => r.resourceId === resource.id).map((r) => r.accessType as AccessType);
}

/**
 * Applies grant/revoke changes one by one; each bad or refused change is reported in `failed`,
 * the rest still apply (as before).
 */
async function applyChanges(
  caller: AuthenticatedUser,
  target: { userId: string } | { groupId: string },
  changes: AccessChange[],
  grant: (resourceName: string, accessType: AccessType) => Promise<{ success: boolean; message: string }>,
  revoke: (resourceName: string) => Promise<{ success: boolean; message: string }>,
): Promise<ChangeResults> {
  const results: ChangeResults = { successful: [], failed: [] };
  for (const { resourceName, accessType, action } of changes) {
    if (!resourceName || !accessType || !action) {
      results.failed.push({ resourceName: resourceName || 'unknown', error: 'Missing required fields: resourceName, accessType, action' });
      continue;
    }
    if (!Object.values(AccessType).includes(accessType as AccessType)) {
      results.failed.push({ resourceName, error: `Invalid access type: ${accessType}` });
      continue;
    }
    if (!['grant', 'revoke'].includes(action)) {
      results.failed.push({ resourceName, error: `Invalid action: ${action}. Must be 'grant' or 'revoke'` });
      continue;
    }
    // The DLP resource is held by workspace owners only (the permission matrix): it cannot be given here.
    if (resourceName === 'DLP' && action === 'grant') {
      results.failed.push({ resourceName, error: 'The Data protection resource cannot be given: workspace owners hold it' });
      continue;
    }
    if (!(await canChangeAccess(caller, resourceName, accessType as AccessType, await currentLevels(target, resourceName)))) {
      results.failed.push({ resourceName, error: `Forbidden: you need at least ${accessType} access on ${resourceName} to change it` });
      continue;
    }
    try {
      const result = action === 'grant' ? await grant(resourceName, accessType as AccessType) : await revoke(resourceName);
      if (result.success) results.successful.push(resourceName);
      else results.failed.push({ resourceName, error: result.message });
    } catch (error) {
      results.failed.push({ resourceName, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }
  return results;
}

/** GET /user-management/users/:id/access */
export const userAccess = controller(api.userManagement.userAccess, async (input) => {
  try {
    const user = await userManagementService.getUser(input.params.id);
    if (!user) throw new ContractError(404, { error: 'User not found' });
    return await userManagementService.getUserAccessReport(input.params.id);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting user access:', error);
    throw internalError();
  }
});

/** PUT /user-management/users/:id/access: the target must be in the caller's workspace. */
export const updateUserAccess = controller(api.userManagement.updateUserAccess, async (input) => {
  try {
    const { id } = input.params;
    const caller = input.user!;
    const user = await userManagementService.getUser(id);
    if (!user || user.workspaceId !== caller.workspaceId) throw new ContractError(404, { error: 'User not found' });
    const results = await applyChanges(
      caller,
      { userId: id },
      input.body.resourceAccess,
      (resourceName, accessType) => userManagementService.grantUserResourceAccess(id, resourceName, accessType, caller.workspaceId!),
      (resourceName) => userManagementService.revokeUserResourceAccess(id, resourceName),
    );
    return { message: 'User access update completed', results };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error updating user access:', error);
    throw internalError();
  }
});

/** GET /user-management/resources */
export const resources = controller(api.userManagement.resources, async () => {
  try {
    const all = await userManagementService.getAllResources();
    const rows = Array.isArray(all) ? all : all.data;
    return {
      data: rows.map((resource) => ({
        id: resource.id,
        name: resource.name,
        description: resource.description,
        createdAt: resource.createdAt,
        updatedAt: resource.updatedAt,
      })),
    };
  } catch (error) {
    logger.error('Error getting all resources:', error);
    throw internalError();
  }
});

/** GET /user-management/permissions: the caller's own (direct and group-inherited). Also /api/auth/permissions. */
export const currentPermissions = controller(api.userManagement.permissions, async (input) => {
  if (!input.user) throw new ContractError(401, { error: 'User not authenticated' });
  try {
    const accessReport = await userManagementService.getUserAccessReport(input.user.id);
    const permissions = accessReport.combinedResources.map((resource) => ({ resourceName: resource.resourceName, accessType: resource.accessType }));
    return { success: true as const, permissions };
  } catch (error) {
    logger.error('Error getting current user permissions:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

/** `auth.permissions`: the same as `currentPermissions`. */
export const authPermissions = controller(api.auth.permissions, (input, reply) => currentPermissions.fn(input, reply));

/** GET /user-management/groups */
export const groups = controller(api.userManagement.groups, async () => {
  try {
    const all = await userManagementService.getAllUserGroupsWithCounts();
    const rows = Array.isArray(all) ? all : all.data;
    return {
      data: rows.map((group) => ({
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        userCount: group._count?.userGroupMappings || 0,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      })),
    };
  } catch (error) {
    logger.error('Error getting all groups:', error);
    throw internalError();
  }
});

/** GET /user-management/groups/:id: the group and its users. */
export const getGroup = controller(api.userManagement.group, async (input) => {
  try {
    const found = await userManagementService.getUserGroupWithMappings(input.params.id);
    if (!found) throw new ContractError(404, { error: 'Group not found' });
    return {
      id: found.id,
      name: found.name,
      alias: found.alias,
      description: found.description,
      userCount: found.userGroupMappings?.length || 0,
      users:
        found.userGroupMappings?.map((mapping) => ({
          id: mapping.user!.id,
          name: mapping.user!.name,
          email: mapping.user!.email,
          status: mapping.user!.status,
        })) || [],
      createdAt: found.createdAt,
      updatedAt: found.updatedAt,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting group by ID:', error);
    throw internalError();
  }
});

/** POST /user-management/groups: answers 201. */
export const createGroup = controller(api.userManagement.createGroup, async (input, reply) => {
    reply.status(201);
  try {
    const { name, alias, description } = input.body;
    const created = await userManagementService.createUserGroup({
      name: name.trim(),
      alias: alias?.trim() || null,
      description: description?.trim() || null,
      workspace: { connect: { id: input.user!.workspaceId! } },
    });
    return {
      id: created.id,
      name: created.name,
      alias: created.alias,
      description: created.description,
      userCount: 0,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    };
  } catch (error) {
    logger.error('Error creating group:', error);
    if (error instanceof Error && error.message.includes('unique')) throw new ContractError(400, { error: 'Group name already exists' });
    throw internalError();
  }
});

/** GET /user-management/groups/:id/permissions */
export const groupPermissions = controller(api.userManagement.groupPermissions, async (input) => {
  try {
    const { id } = input.params;
    const found = await userManagementService.getUserGroup(id);
    if (!found) throw new ContractError(404, { error: 'Group not found' });
    const groupAccess = await userManagementService.getGroupAccess(id);
    return {
      group: { id: found.id, name: found.name, description: found.description },
      permissions: groupAccess.map((access) => ({
        id: access.id,
        resourceName: access.resource.name,
        resourceDescription: access.resource.description,
        accessType: access.accessType,
        createdAt: access.createdAt,
        updatedAt: access.updatedAt,
      })),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting group permissions:', error);
    throw internalError();
  }
});

/** PUT /user-management/groups/:id/permissions: the group must be in the caller's workspace. */
export const updateGroupPermissions = controller(api.userManagement.updateGroupPermissions, async (input) => {
  try {
    const { id } = input.params;
    const caller = input.user!;
    const found = await userManagementService.getUserGroup(id);
    if (!found || found.workspaceId !== caller.workspaceId) throw new ContractError(404, { error: 'Group not found' });
    const results = await applyChanges(
      caller,
      { groupId: id },
      input.body.permissions,
      (resourceName, accessType) => userManagementService.grantGroupResourceAccess(id, resourceName, accessType, caller.workspaceId!),
      (resourceName) => userManagementService.revokeGroupResourceAccess(id, resourceName),
    );
    return { message: 'Group permissions update completed', results };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error updating group permissions:', error);
    throw internalError();
  }
});
