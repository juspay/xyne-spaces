import { GuestEntity, WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { UserManagementService } from '@/services/userManagementService';
import { orchestratorWrites } from '@/services/indexing/orchestratorClient';
import type { UserWithMappings } from '@/types/database';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { userSchema } from '@/vespa/src/types';

/** The user directory (UserManagementController and AffinityController before): no req/res, same answers. */

const userManagementService = UserManagementService.getInstance();
type User = AuthenticatedUser | undefined;

const internalError = () => new ContractError(500, { error: 'Internal server error' });

/** A user's groups, as every directory answer lists them. */
function groupsOf(user: UserWithMappings) {
  return user.userGroupMappings.reduce(
    (acc, mapping) => {
      if (mapping.userGroup) {
        acc.push({ id: mapping.userGroup.id, name: mapping.userGroup.name, alias: mapping.userGroup.alias, description: mapping.userGroup.description });
      }
      return acc;
    },
    [] as Array<{ id: string; name: string; alias: string | null; description: string | null }>,
  );
}

/**
 * The row fields a user-search caller receives. Kept broad so existing consumers keep working;
 * `providerUserId` and `metadata` are held back: the first is the external identity-provider
 * subject, the second is free-form and not part of any caller's contract.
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
    userGroups: groupsOf(user),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/** GET /users/search?q=&limit=&offset= */
export const searchUsers = controller(api.users.search, async (input) => {
  try {
    const { q } = input.query;
    const limit = input.query.limit ? parseInt(input.query.limit) : 10;
    const offset = input.query.offset ? parseInt(input.query.offset) : 0;
    if (!q) throw new ContractError(400, { error: 'Search query (q) is required' });
    const result = await userManagementService.searchUsers(q, { page: Math.floor(offset / limit) + 1, pageSize: limit });
    if ('data' in result) {
      const { page, pageSize, total, totalPages } = result.pagination;
      return { data: result.data.map(toUserSearchResult), pagination: { page, pageSize, total, totalPages } };
    }
    return { data: result.map(toUserSearchResult), pagination: { page: 1, pageSize: result.length, total: result.length, totalPages: 1 } };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error searching users:', error);
    throw internalError();
  }
});

/** Workspace admins and owners only. */
function requireWorkspaceAdmin(user: User): AuthenticatedUser {
  if (!user) throw new ContractError(401, { error: 'Unauthorized' });
  if (user.role !== WorkspaceRole.ADMIN && user.role !== WorkspaceRole.OWNER) {
    throw new ContractError(403, { error: 'Only workspace admins can manage guest users' });
  }
  return user;
}

/** GET /users/guests: the workspace's guests and what each can open. */
export const guestUsers = controller(api.users.guests, async (input) => {
  try {
    const user = requireWorkspaceAdmin(input.user);
    return { data: await userManagementService.getWorkspaceGuestsWithAccess(user.workspaceId!) };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting guest users:', error);
    throw internalError();
  }
});

/** DELETE /users/guests/:userId/access/:entityType/:entityId: removes one guest grant. */
export const revokeGuestAccess = controller(api.users.revokeGuestAccess, async (input) => {
  try {
    const user = requireWorkspaceAdmin(input.user);
    const { userId, entityType, entityId } = input.params;
    if (!userId || !entityType || !entityId) throw new ContractError(400, { error: 'Missing guest access target' });
    if (!Object.values(GuestEntity).includes(entityType as GuestEntity)) throw new ContractError(400, { error: 'Invalid guest entity type' });
    const result = await userManagementService.revokeGuestEntityAccess({
      workspaceId: user.workspaceId!,
      userId,
      accessibleEntityType: entityType as GuestEntity,
      accessibleEntityId: entityId,
    });
    if (!result.revoked) throw new ContractError(404, { error: 'Guest access mapping not found' });
    return { success: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error revoking guest access:', error);
    throw internalError();
  }
});

// Keys are stored as "channel:{id}" or "user:{id}": the prefix is stripped so callers look up by bare id.
function vespaTensorToRecord(tensor: any, prefix: string): Record<string, number> {
  const result: Record<string, number> = {};
  if (!tensor?.cells) return result;
  const strip = (k: string) => (k.startsWith(prefix) ? k.slice(prefix.length) : k);
  if (Array.isArray(tensor.cells)) {
    for (const cell of tensor.cells) {
      if (cell.address?.key !== undefined && cell.value !== undefined) result[strip(cell.address.key)] = cell.value;
    }
  } else if (typeof tensor.cells === 'object') {
    for (const [key, value] of Object.entries(tensor.cells)) result[strip(key)] = Number(value);
  }
  return result;
}

/** GET /users/me/affinity: personalisation weights. Empty weights when there are none or Vespa fails. */
export const myAffinity = controller(api.users.myAffinity, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    const userDoc = await orchestratorWrites.getDocument(userId, userSchema);
    if (!userDoc) {
      logger.info('[AFFINITY] No affinity doc found for user, returning empty weights', { userId });
      return { channelWeights: {}, userWeights: {} };
    }
    return {
      channelWeights: vespaTensorToRecord(userDoc.fields?.channelWeights, 'channel:'),
      userWeights: vespaTensorToRecord(userDoc.fields?.userWeights, 'user:'),
    };
  } catch (error) {
    logger.warn('[AFFINITY] Failed to fetch affinity weights', { userId, error: error instanceof Error ? error.message : String(error) });
    return { channelWeights: {}, userWeights: {} };
  }
});

/** PATCH /users/me/calendar-visibility */
export const updateCalendarVisibility = controller(api.users.calendarVisibility, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    const { visibility } = input.body;
    await userManagementService.updateUser(userId, { calendarVisibility: visibility });
    return { success: true as const, calendarVisibility: visibility };
  } catch (error) {
    logger.error('Error updating calendar visibility:', error);
    throw internalError();
  }
});

/** GET /users/:id */
export const getUser = controller(api.users.get, async (input) => {
  try {
    const user = await userManagementService.getUserWithMappings(input.params.id);
    if (!user) throw new ContractError(404, { error: 'User not found' });
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      picture: user.picture,
      status: user.status,
      userGroups: groupsOf(user),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting user by ID:', error);
    throw internalError();
  }
});
