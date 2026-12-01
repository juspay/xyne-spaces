import { Request, Response } from 'express';
import type { Prisma } from '@prisma/client';
import type { Readable } from 'node:stream';
import { UserManagementService } from '../services/userManagementService';
import { getStorageService } from '../services/storage';
import { GuestEntity, AccessType, CalendarVisibility, WorkspaceRole, OrgRole, api } from '@xyne/shared';
import { repositories } from '@/database/repositories';
import { logger } from '../utils/logger';
import { setSafeInlineImageHeaders } from '../utils/safeAttachmentDownload';
import { DatabaseClient } from '@/database/client';
import { isClientFileEncryption } from '@/middleware/clientFileEncryption';
import { ContractError, controller, file } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';
import { currentRequest } from '@/database/tenant/context';
import { uploadConfig } from '../middleware/upload';
import type { UserWithMappings } from '../types/database';

const storageService = getStorageService();
const userManagementService = UserManagementService.getInstance();

const ACCESS_RANK: Record<string, number> = {
  [AccessType.READ]: 1,
  [AccessType.WRITE]: 2,
  [AccessType.ADMIN]: 3,
};

/**
 * Privilege-escalation guard for grant/revoke endpoints. Holding WRITE on USER-MANAGEMENT
 * lets a caller edit access, but never beyond what they hold themselves: the level required
 * on `resourceName` is the higher of the level being granted/revoked and the level the
 * target currently holds there (so a revoke can't be used to strip an ADMIN either).
 * Workspace/org owners and admins are exempt.
 */
async function canChangeAccess(
  req: Request,
  resourceName: string,
  requestedLevel: AccessType,
  targetCurrentLevels: AccessType[],
): Promise<boolean> {
  const u = req.user!;
  if (
    u.orgRole === OrgRole.OWNER ||
    u.orgRole === OrgRole.ADMIN ||
    u.role === WorkspaceRole.OWNER ||
    u.role === WorkspaceRole.ADMIN
  ) {
    return true;
  }
  const resource = await DatabaseClient.getInstance().resource.findUnique({
    where: { name: resourceName },
  });
  if (!resource) return true; // the grant/revoke itself reports the unknown resource
  const required = [requestedLevel, ...targetCurrentLevels].reduce(
    (max, l) => (ACCESS_RANK[l] > ACCESS_RANK[max] ? l : max),
    AccessType.READ,
  );
  return repositories.resourceAccess.hasAccess(u.id, resource.id, required);
}

async function currentLevels(
  target: { userId: string } | { groupId: string },
  resourceName: string,
): Promise<AccessType[]> {
  const resource = await DatabaseClient.getInstance().resource.findUnique({
    where: { name: resourceName },
  });
  if (!resource) return [];
  const rows =
    'userId' in target
      ? await repositories.resourceAccess.findUserResourceAccess(target.userId, resource.id)
      : await repositories.resourceAccess.findByGroup(target.groupId);
  return rows.filter((r) => r.resourceId === resource.id).map((r) => r.accessType as AccessType);
}

/**
 * The row fields a user-search caller receives. Kept broad so existing consumers keep
 * working; `providerUserId` and `metadata` are held back — the first is the external
 * identity-provider subject, the second is free-form and not part of any caller's contract.
 */
function toUserSearchResult(user: UserWithMappings) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    picture: user.picture,
    displayName: user.displayName,
    status: user.status,
    userType: user.userType,
    authProvider: user.authProvider,
    workspaceId: user.workspaceId,
    role: user.role,
    orgMemberId: user.orgMemberId,
    leftAt: user.leftAt,
    statusEmoji: user.statusEmoji,
    statusContent: user.statusContent,
    statusExpiryAt: user.statusExpiryAt,
    lastActiveAt: user.lastActiveAt,
    notificationsPausedUntil: user.notificationsPausedUntil,
    assignmentUnavailableUntil: user.assignmentUnavailableUntil,
    calendarVisibility: user.calendarVisibility,
    activityStatus: user.activityStatus,
    userGroups: user.userGroupMappings.reduce((acc, mapping) => {
      if (mapping.userGroup) {
        acc.push({
          id: mapping.userGroup.id,
          name: mapping.userGroup.name,
          alias: mapping.userGroup.alias,
          description: mapping.userGroup.description,
        });
      }
      return acc;
    }, [] as Array<{ id: string; name: string; alias: string | null; description: string | null }>),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export class UserManagementController {
  private static instance: UserManagementController;

  private constructor() {}

  public static getInstance(): UserManagementController {
    if (!UserManagementController.instance) {
      UserManagementController.instance = new UserManagementController();
    }
    return UserManagementController.instance;
  }

  /**
   * Get all users with pagination
   */
  getAllUsers = async (req: Request, res: Response): Promise<void> => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 10;
      const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;

      // Validate pagination parameters
      if (limit < 1 || limit > 400) {
        res.status(400).json({ error: 'Limit must be between 1 and 400' });
        return;
      }

      if (offset < 0) {
        res.status(400).json({ error: 'Offset must be non-negative' });
        return;
      }

      // Directory fields only (id, name, picture, status), selected in the query itself.
      const result = await userManagementService.listDirectoryUsers({
        page: Math.floor(offset / limit) + 1,
        pageSize: limit
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error('Error getting all users:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Get user details by ID
   */
  getUserById = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      const user = await userManagementService.getUserWithMappings(id);

      if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const response = {
        id: user.id,
        name: user.name,
        email: user.email,
        picture: user.picture,
        status: user.status,
        userGroups: user.userGroupMappings.reduce((acc, mapping) => {
          if (mapping.userGroup) {
            acc.push({
              id: mapping.userGroup.id,
              name: mapping.userGroup.name,
              alias: mapping.userGroup.alias,
              description: mapping.userGroup.description
            });
          }
          return acc;
        }, [] as Array<{ id: string; name: string; alias: string | null; description: string | null }>),
        createdAt: user.createdAt,
        updatedAt: user.updatedAt
      };

      res.status(200).json(response);
    } catch (error) {
      logger.error('Error getting user by ID:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  getGuestUsers = async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      if (user.role !== WorkspaceRole.ADMIN && user.role !== WorkspaceRole.OWNER) {
        res.status(403).json({ error: 'Only workspace admins can manage guest users' });
        return;
      }

      const guests = await userManagementService.getWorkspaceGuestsWithAccess(user.workspaceId);
      res.status(200).json({ data: guests });
    } catch (error) {
      logger.error('Error getting guest users:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  revokeGuestAccess = async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      if (user.role !== WorkspaceRole.ADMIN && user.role !== WorkspaceRole.OWNER) {
        res.status(403).json({ error: 'Only workspace admins can manage guest users' });
        return;
      }

      const { userId, entityType, entityId } = req.params;
      if (!userId || !entityType || !entityId) {
        res.status(400).json({ error: 'Missing guest access target' });
        return;
      }

      if (!Object.values(GuestEntity).includes(entityType as GuestEntity)) {
        res.status(400).json({ error: 'Invalid guest entity type' });
        return;
      }

      const result = await userManagementService.revokeGuestEntityAccess({
        workspaceId: user.workspaceId,
        userId,
        accessibleEntityType: entityType as GuestEntity,
        accessibleEntityId: entityId,
      });

      if (!result.revoked) {
        res.status(404).json({ error: 'Guest access mapping not found' });
        return;
      }

      res.status(200).json({ success: true });
    } catch (error) {
      logger.error('Error revoking guest access:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Get user access permissions
   */
  getUserAccess = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // Check if user exists
      const user = await userManagementService.getUser(id);
      if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const accessReport = await userManagementService.getUserAccessReport(id);

      res.status(200).json(accessReport);
    } catch (error) {
      logger.error('Error getting user access:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Update user access permissions
   */
  updateUserAccess = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { resourceAccess } = req.body;

      // Validate request body
      if (!Array.isArray(resourceAccess)) {
        res.status(400).json({ error: 'resourceAccess must be an array' });
        return;
      }

      // Check if user exists and belongs to the caller's workspace
      const user = await userManagementService.getUser(id);
      if (!user || user.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const results = {
        successful: [] as string[],
        failed: [] as { resourceName: string; error: string }[]
      };

      // Process each resource access update
      for (const access of resourceAccess) {
        const { resourceName, accessType, action } = access;

        if (!resourceName || !accessType || !action) {
          results.failed.push({
            resourceName: resourceName || 'unknown',
            error: 'Missing required fields: resourceName, accessType, action'
          });
          continue;
        }

        if (!Object.values(AccessType).includes(accessType)) {
          results.failed.push({
            resourceName,
            error: `Invalid access type: ${accessType}`
          });
          continue;
        }

        if (!['grant', 'revoke'].includes(action)) {
          results.failed.push({
            resourceName,
            error: `Invalid action: ${action}. Must be 'grant' or 'revoke'`
          });
          continue;
        }

        if (
          !(await canChangeAccess(
            req,
            resourceName,
            accessType,
            await currentLevels({ userId: id }, resourceName),
          ))
        ) {
          results.failed.push({
            resourceName,
            error: `Forbidden: you need at least ${accessType} access on ${resourceName} to change it`,
          });
          continue;
        }

        try {
          if (action === 'grant') {
            const result = await userManagementService.grantUserResourceAccess(
                id,
                resourceName,
                accessType,
                req.user!.workspaceId!
              );
            if (result.success) {
              results.successful.push(resourceName);
            } else {
              results.failed.push({ resourceName, error: result.message });
            }
          } else {
            const result = await userManagementService.revokeUserResourceAccess(
                id,
                resourceName
              );
            if (result.success) {
              results.successful.push(resourceName);
            } else {
              results.failed.push({ resourceName, error: result.message });
            }
          }
        } catch (error) {
          results.failed.push({
            resourceName,
            error: error instanceof Error ? error.message : 'Unknown error'
          });
        }
      }

      res.status(200).json({
        message: 'User access update completed',
        results
      });
    } catch (error) {
      logger.error('Error updating user access:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Get all resources
   */
  getAllResources = async (_req: Request, res: Response): Promise<void> => {
    try {
      const resources = await userManagementService.getAllResources();

      const response = Array.isArray(resources) ? resources : resources.data;

      res.status(200).json({
        data: response.map(resource => ({
          id: resource.id,
          name: resource.name,
          description: resource.description,
          createdAt: resource.createdAt,
          updatedAt: resource.updatedAt
        }))
      });
    } catch (error) {
      logger.error('Error getting all resources:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Update user status (activate/deactivate)
   */
  updateUserStatus = controller(api.userManagement.updateUserStatus, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { id } = input.params;
      const status = input.body.status as string | undefined;

      if (!status || !['ACTIVE', 'INACTIVE'].includes(status)) {
        throw new ContractError(400, { error: 'Invalid status. Must be ACTIVE or INACTIVE' });
      }

      // Ensure the target user belongs to the caller's workspace
      const targetUser = await userManagementService.getUser(id);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }

      const updatedUser = await userManagementService.updateUser(id, { status });

      return {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        status: updatedUser.status,
        createdAt: updatedUser.createdAt,
        updatedAt: updatedUser.updatedAt
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error updating user status:', error);
      if (error instanceof Error && error.message.includes('not found')) {
        throw new ContractError(404, { error: 'User not found' });
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Get current user's permissions
   */
  getCurrentUserPermissions = async (req: Request, res: Response): Promise<void> => {
    try {
      // Get the current user from the request (set by auth middleware)
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const userId = req.user.id;

      // Get user's resource access permissions
      const accessReport = await userManagementService.getUserAccessReport(userId);

      // Transform the combined permissions (both direct and group-inherited) for frontend consumption
      const permissions = accessReport.combinedResources.map(resource => ({
        resourceName: resource.resourceName,
        accessType: resource.accessType
      }));

      res.status(200).json({
        success: true,
        permissions
      });
    } catch (error) {
      logger.error('Error getting current user permissions:', error);
      res.status(500).json({ 
        success: false,
        error: 'Internal server error' 
      });
    }
  };

  getCurrentUserRoles = async (req: Request, res: Response): Promise<void> => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const roleIds = await userManagementService.getCurrentUserRoleIds(
        req.user.id,
        req.user.workspaceId,
      );
      res.status(200).json({ success: true, roleIds });
    } catch (error) {
      logger.error('Error getting current user roles:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  };

  /**
   * Search users
   */
  searchUsers = async (req: Request, res: Response): Promise<void> => {
    try {
      const { q } = req.query;
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 10;
      const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;

      if (!q || typeof q !== 'string') {
        res.status(400).json({ error: 'Search query (q) is required' });
        return;
      }

      const result = await userManagementService.searchUsers(q, {
        page: Math.floor(offset / limit) + 1,
        pageSize: limit
      });

      if ('data' in result) {
        // Paginated result
        const response = {
          data: result.data.map(toUserSearchResult),
          pagination: {
            page: result.pagination.page,
            pageSize: result.pagination.pageSize,
            total: result.pagination.total,
            totalPages: result.pagination.totalPages,
          }
        };
        res.status(200).json(response);
      } else {
        // Non-paginated result
        const response = {
          data: result.map(toUserSearchResult),
          pagination: {
            page: 1,
            pageSize: result.length,
            total: result.length,
            totalPages: 1,
          }
        };
        res.status(200).json(response);
      }
    } catch (error) {
      logger.error('Error searching users:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // ==================== GROUP MANAGEMENT METHODS ====================

  /**
   * Get all user groups
   */
  getAllGroups = async (_req: Request, res: Response): Promise<void> => {
    try {
      const groups = await userManagementService.getAllUserGroupsWithCounts();

      const groupsArray = Array.isArray(groups) ? groups : groups.data;

      res.status(200).json({
        data: groupsArray.map((group: any) => ({
          id: group.id,
          name: group.name,
          alias: group.alias,
          description: group.description,
          userCount: group._count?.userGroupMappings || 0,
          createdAt: group.createdAt,
          updatedAt: group.updatedAt
        }))
      });
    } catch (error) {
      logger.error('Error getting all groups:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Get group details by ID
   */
  getGroupById = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      const group = await userManagementService.getUserGroupWithMappings(id);

      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      res.status(200).json({
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        userCount: group.userGroupMappings?.length || 0,
        users: group.userGroupMappings?.map((mapping: any) => ({
          id: mapping.user.id,
          name: mapping.user.name,
          email: mapping.user.email,
          status: mapping.user.status
        })) || [],
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      });
    } catch (error) {
      logger.error('Error getting group by ID:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Create a new user group
   */
  createGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { name, alias, description } = req.body;

      if (!name || typeof name !== 'string' || name.trim().length === 0) {
        res.status(400).json({ error: 'Group name is required and must be a non-empty string' });
        return;
      }

      if (alias && typeof alias !== 'string') {
        res.status(400).json({ error: 'Alias must be a string' });
        return;
      }

      if (description && typeof description !== 'string') {
        res.status(400).json({ error: 'Description must be a string' });
        return;
      }

      const group = await userManagementService.createUserGroup({
        name: name.trim(),
        alias: alias?.trim() || null,
        description: description?.trim() || null,
        workspace: { connect: { id: req.user!.workspaceId! } }
      });

      res.status(201).json({
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        userCount: 0,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      });
    } catch (error) {
      logger.error('Error creating group:', error);
      if (error instanceof Error && error.message.includes('unique')) {
        res.status(400).json({ error: 'Group name already exists' });
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

  /**
   * Update a user group
   */
  updateGroup = controller(api.userManagement.updateGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { id } = input.params;
      const { name, alias, description } = input.body;

      if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) {
        throw new ContractError(400, { error: 'Group name must be a non-empty string' });
      }

      if (alias !== undefined && typeof alias !== 'string') {
        throw new ContractError(400, { error: 'Alias must be a string' });
      }

      if (description !== undefined && typeof description !== 'string') {
        throw new ContractError(400, { error: 'Description must be a string' });
      }

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const updateData: { name?: string; alias?: string | null; description?: string | null } = {};
      if (name !== undefined) updateData.name = (name as string).trim();
      if (alias !== undefined) updateData.alias = (alias as string | null)?.trim() || null;
      if (description !== undefined) updateData.description = (description as string | null)?.trim() || null;

      const group = await userManagementService.updateUserGroup(id, updateData);

      return {
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error updating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else if (error.message.includes('unique')) {
          throw new ContractError(400, { error: 'Group name already exists' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Delete a user group
   */
  deleteGroup = controller(api.userManagement.deleteGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { id } = input.params;

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      await userManagementService.deleteUserGroup(id);

      return { message: 'Group deleted successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error deleting group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else if (error.message.includes('Cannot delete')) {
          throw new ContractError(400, { error: error.message });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Deactivate a user group (soft delete)
   */
  deactivateGroup = controller(api.userManagement.deactivateGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { id } = input.params;

      await userManagementService.deactivateUserGroup(id);

      return { message: 'Group deactivated successfully' };
    } catch (error) {
      logger.error('Error deactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Reactivate a user group
   */
  reactivateGroup = controller(api.userManagement.reactivateGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { id } = input.params;

      await userManagementService.reactivateUserGroup(id);

      return { message: 'Group reactivated successfully' };
    } catch (error) {
      logger.error('Error reactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Assign user to group
   */
  assignUserToGroup = controller(api.userManagement.assignUserToGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { groupId, userId } = input.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }
      if (!targetGroup || targetGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const result = await userManagementService.assignUserToGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          throw new ContractError(404, { error: result.message });
        } else {
          throw new ContractError(400, { error: result.message });
        }
      }

      return { message: 'User assigned to group successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error assigning user to group:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  /**
   * Remove user from group (assign to default group)
   */
  removeUserFromGroup = controller(api.userManagement.removeUserFromGroup, { checks: { acl: routeAcl() } }, async (input) => {
    try {
      const { groupId, userId } = input.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }
      if (!targetGroup || targetGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const result = await userManagementService.removeUserFromGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          throw new ContractError(404, { error: result.message });
        } else {
          throw new ContractError(400, { error: result.message });
        }
      }

      return { message: 'User removed from group successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error removing user from group:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  // ==================== GROUP PERMISSION MANAGEMENT METHODS ====================

  /**
   * Get group permissions
   */
  getGroupPermissions = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // Check if group exists
      const group = await userManagementService.getUserGroup(id);
      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const groupAccess = await userManagementService.getGroupAccess(id);

      res.status(200).json({
        group: {
          id: group.id,
          name: group.name,
          description: group.description
        },
        permissions: groupAccess.map(access => ({
          id: access.id,
          resourceName: access.resource.name,
          resourceDescription: access.resource.description,
          accessType: access.accessType,
          createdAt: access.createdAt,
          updatedAt: access.updatedAt
        }))
      });
    } catch (error) {
      logger.error('Error getting group permissions:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Update group permissions
   */
  updateGroupPermissions = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { permissions } = req.body;

      // Validate request body
      if (!Array.isArray(permissions)) {
        res.status(400).json({ error: 'permissions must be an array' });
        return;
      }

      // Check if group exists and belongs to the caller's workspace
      const group = await userManagementService.getUserGroup(id);
      if (!group || group.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const results = {
        successful: [] as string[],
        failed: [] as { resourceName: string; error: string }[]
      };

      // Process each permission update
      for (const permission of permissions) {
        const { resourceName, accessType, action } = permission;

        if (!resourceName || !accessType || !action) {
          results.failed.push({
            resourceName: resourceName || 'unknown',
            error: 'Missing required fields: resourceName, accessType, action'
          });
          continue;
        }

        if (!Object.values(AccessType).includes(accessType)) {
          results.failed.push({
            resourceName,
            error: `Invalid access type: ${accessType}`
          });
          continue;
        }

        if (!['grant', 'revoke'].includes(action)) {
          results.failed.push({
            resourceName,
            error: `Invalid action: ${action}. Must be 'grant' or 'revoke'`
          });
          continue;
        }

        if (
          !(await canChangeAccess(
            req,
            resourceName,
            accessType,
            await currentLevels({ groupId: id }, resourceName),
          ))
        ) {
          results.failed.push({
            resourceName,
            error: `Forbidden: you need at least ${accessType} access on ${resourceName} to change it`,
          });
          continue;
        }

        try {
          if (action === 'grant') {
            const result = await userManagementService.grantGroupResourceAccess(
                id,
                resourceName,
                accessType,
                req.user!.workspaceId!
              );
            if (result.success) {
              results.successful.push(resourceName);
            } else {
              results.failed.push({ resourceName, error: result.message });
            }
          } else {
            const result = await userManagementService.revokeGroupResourceAccess(
                id,
                resourceName
              );
            if (result.success) {
              results.successful.push(resourceName);
            } else {
              results.failed.push({ resourceName, error: result.message });
            }
          }
        } catch (error) {
          results.failed.push({
            resourceName,
            error: error instanceof Error ? error.message : 'Unknown error'
          });
        }
      }

      res.status(200).json({
        message: 'Group permissions update completed',
        results
      });
    } catch (error) {
      logger.error('Error updating group permissions:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Save the current user's questionnaire response.
   */
  saveQuestionnaireResponse = controller(api.users.saveQuestionnaire, async (input) => {
    try {
      const userId = input.user?.id;
      const workspaceId = input.user?.workspaceId;
      if (!userId || !workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const { questionnaireType, payload } = input.body;

      if (typeof questionnaireType !== 'string' || !questionnaireType.trim()) {
        throw new ContractError(400, { error: 'questionnaireType is required' });
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ContractError(400, { error: 'payload must be an object' });
      }

      const type = questionnaireType.trim();
      const questionnairePayload = payload as Prisma.InputJsonValue;
      const prisma = DatabaseClient.getInstance();
      const normalizedEmail =
        type === 'onboarding'
          ? (
              await prisma.user.findUnique({
                where: { id: userId },
                select: { email: true },
              })
            )?.email.toLowerCase().trim()
          : undefined;

      if (type === 'onboarding' && !normalizedEmail) {
        throw new ContractError(400, { error: 'User email is required for onboarding questionnaire' });
      }

      if (type === 'onboarding') {
        const saved = await prisma.questionnaireResponse.upsert({
          where: {
            email_questionnaireType: {
              email: normalizedEmail!,
              questionnaireType: type,
            },
          },
          update: {
            workspaceId,
            userId,
            payload: questionnairePayload,
            updatedAt: new Date(),
          },
          create: {
            workspaceId,
            userId,
            email: normalizedEmail,
            questionnaireType: type,
            payload: questionnairePayload,
          },
        });

        return {
          id: saved.id,
          questionnaireType: saved.questionnaireType,
          payload: saved.payload,
        };
      }

      const saved = await prisma.questionnaireResponse.upsert({
        where: {
          workspaceId_questionnaireType_userId: {
            workspaceId,
            questionnaireType: type,
            userId,
          },
        },
        update: {
          payload: questionnairePayload,
          updatedAt: new Date(),
        },
        create: {
          workspaceId,
          userId,
          email: null,
          questionnaireType: type,
          payload: questionnairePayload,
        },
      });

      return {
        id: saved.id,
        questionnaireType: saved.questionnaireType,
        payload: saved.payload,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error saving questionnaire response:', error);
      throw new ContractError(500, { error: 'Failed to save questionnaire response' });
    }
  });

  /**
   * Upload profile picture
   */
  uploadProfilePicture = controller(api.users.uploadPicture, { upload: uploadConfig.single('picture') }, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const file = input.files?.[0];
      if (!file) {
        throw new ContractError(400, { error: 'No file provided' });
      }

      // Validate file type
      const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
      if (!ALLOWED_TYPES.includes(file.mimetype)) {
        throw new ContractError(400, { error: 'Invalid file type. Only JPG, PNG, and WebP are allowed.' });
      }

      // Validate file size (max 5MB)
      const MAX_FILE_SIZE = 5 * 1024 * 1024;
      if (file.size > MAX_FILE_SIZE) {
        throw new ContractError(413, { error: 'File too large. Maximum size is 5MB.' });
      }

      // Use the userManagementService to upload picture
      const picturePath = await userManagementService.uploadProfilePicture(userId, file);

      return { picture: picturePath };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading profile picture:', error);
      throw new ContractError(500, { error: 'Failed to upload profile picture' });
    }
  });

  /**
   * Remove profile picture for the current user.
   * DELETE /api/users/me/picture
   */
  removeProfilePicture = controller(api.users.removePicture, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }
      await userManagementService.removeProfilePicture(userId);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error removing profile picture:', error);
      throw new ContractError(500, { error: 'Failed to remove profile picture' });
    }
  });

  /**
   * Stream profile picture for a user
   * GET /api/users/:id/picture
   *
   * Cache strategy mirrors emoji service:
   * - Picture path includes timestamp, so it changes with each upload
   * - Changed path = new URL = browser never has it cached
   * - Safe to use 1-year cache since URL changes = new content
   */
  streamProfilePicture = controller(api.users.picture, async (input, reply) => {
    try {
      const { id } = input.params;
      const user = await userManagementService.getUser(id);

      if (!user?.picture) {
        throw new ContractError(404, { error: 'Profile picture not found' });
      }

      const gcsPath = user.picture;
      const fileExists = await storageService.fileExists(gcsPath);
      if (!fileExists) {
        throw new ContractError(404, { error: 'Profile picture file not found' });
      }

      const metadata = await storageService.getFileMetadata(gcsPath);
      const fileSize = parseInt(String(metadata.size || '0'), 10);

      setSafeInlineImageHeaders(reply, metadata.contentType || 'image/png');
      // An encrypted picture goes out as the caller's transit container: its length is not the
      // stored size, and only that caller's browser may cache it. The clientFileEncryption
      // middleware marks the request itself, so it is read from the request's scope.
      const request = currentRequest();
      const clientEncrypted = request ? isClientFileEncryption(request) : false;
      if (!clientEncrypted) reply.header('Content-Length', String(fileSize));
      // Cache for 1 year - safe because picture path includes timestamp and changes on each upload
      reply.header('Cache-Control', `${clientEncrypted ? 'private' : 'public'}, max-age=31536000`);

      const stream = await storageService.createReadStream(gcsPath);
      return file(stream as Readable);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error streaming profile picture:', error);
      throw new ContractError(500, { error: 'Failed to stream profile picture' });
    }
  });

  /**
   * Upload voice signature audio and extract/store speaker embedding.
   * POST /api/users/me/voice-signature
   *
   * The audio file (WAV/OGG/MP3/WebM) is forwarded to the Python agent's
   * /embed-voice endpoint, which returns a 256-dim float32 embedding.
   * Only the 1024-byte packed embedding is persisted — the audio is discarded.
   */
  uploadVoiceSignature = controller(api.users.uploadVoiceSignature, { upload: uploadConfig.single('audio') }, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const file = input.files?.[0];
      if (!file) {
        throw new ContractError(400, { error: 'No audio file provided' });
      }

      const ALLOWED_AUDIO_TYPES = [
        'audio/wav', 'audio/wave', 'audio/x-wav',
        'audio/ogg', 'audio/mpeg', 'audio/mp3',
        'audio/webm', 'video/webm',  // browsers record webm
        'audio/mp4',
      ];
      if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
        throw new ContractError(400, { error: `Unsupported audio format: ${file.mimetype}` });
      }

      // 50 MB hard cap — a 30-second WAV at 48kHz 16-bit is ~2.8 MB
      const MAX_SIZE = 50 * 1024 * 1024;
      if (file.size > MAX_SIZE) {
        throw new ContractError(413, { error: 'Audio file too large (max 50 MB)' });
      }

      return await userManagementService.uploadVoiceSignature(userId, file);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading voice signature:', error);
      throw new ContractError(500, { error: 'Failed to process voice signature' });
    }
  });

  /**
   * Delete voice signature for the current user.
   * DELETE /api/users/me/voice-signature
   */
  deleteVoiceSignature = controller(api.users.deleteVoiceSignature, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }
      await userManagementService.deleteVoiceSignature(userId);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error deleting voice signature:', error);
      throw new ContractError(500, { error: 'Failed to delete voice signature' });
    }
  });

  updateCalendarVisibility = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const { visibility } = req.body;
      if (visibility !== CalendarVisibility.PUBLIC && visibility !== CalendarVisibility.PRIVATE) {
        res.status(400).json({ error: 'visibility must be PUBLIC or PRIVATE' });
        return;
      }
      await userManagementService.updateUser(userId, { calendarVisibility: visibility });
      res.json({ success: true, calendarVisibility: visibility });
    } catch (error) {
      logger.error('Error updating calendar visibility:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

}

export const userManagementController = UserManagementController.getInstance();
