import { AccessType, OrgRole, WorkspaceRole } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { aclService } from '@/services/aclService';
import { ContractError, type AccessCheck } from './api';

/**
 * Typed access checks for dashboard (`session`) routes: the same decisions and answers as the
 * middlewares they replace (`authorize` in middleware/authorize.ts, and the session login's former
 * `requireAdmin` / `requireAdminOrOwner`), as checks that run after the request is validated.
 */

const prisma = DatabaseClient.getInstance();

/** The ACL resource the backfill and migration admin routes need ADMIN on. */
const BACKFILL_ADMIN_RESOURCE = 'TICKET-MIGRATION';

/** ADMIN on the backfill resource: the backfill and migration admin routes. */
export function backfillAdminAccess(): AccessCheck<void> {
  return resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN);
}

/**
 * The logged-in user must hold `resourceName` at `requiredAccess` (READ is also met by WRITE and
 * ADMIN, WRITE by ADMIN: `hasAccess` applies that hierarchy). As `authorize`: 403 when the
 * resource is not configured or access is missing, 500 when the lookup fails.
 */
export function resourceAccess(resourceName: string, requiredAccess: AccessType): AccessCheck<void> {
  return async ({ user }) => {
    if (!user) {
      throw new ContractError(401, { error: 'Authentication required', message: 'Please authenticate to access this resource' });
    }
    try {
      logger.info(`Authorizing user ${user.id} for resource ${resourceName} with access ${requiredAccess}`);
      const resource = await prisma.resource.findUnique({ where: { name: resourceName } });
      if (!resource) {
        logger.warn(`Authorization failed: Resource "${resourceName}" not found.`);
        throw new ContractError(403, { error: 'Forbidden', message: 'Resource not configured for access control.' });
      }
      const hasAccess = await repositories.resourceAccess.hasAccess(user.id, resource.id, requiredAccess);
      logger.info(`Access check result for user ${user.id}: ${hasAccess ? 'Granted' : 'Denied'}`);
      if (hasAccess) return;
      logger.warn(`Authorization failed for user ${user.id} on resource ${resourceName} with access ${requiredAccess}`);
      throw new ContractError(403, { error: 'Forbidden', message: 'You do not have the required permissions to access this resource' });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Authorization error:', error);
      throw new ContractError(500, { error: 'Internal Server Error', message: 'An error occurred during authorization' });
    }
  };
}

/** Workspace admin or owner; org roles do not count. `message` is what anyone else is told. */
export function workspaceAdmin(message: string): AccessCheck<void> {
  return async ({ user }) => {
    if (!user) {
      throw new ContractError(401, { error: 'Authentication required', message: 'Please authenticate to access this resource' });
    }
    if (user.role !== WorkspaceRole.ADMIN && user.role !== WorkspaceRole.OWNER) {
      throw new ContractError(403, { error: 'Forbidden', message });
    }
  };
}

/** Workspace or organization admin or owner, as `requireAdminOrOwner`. */
export function adminOrOwner(): AccessCheck<void> {
  return async ({ user }) => {
    if (!user) {
      throw new ContractError(401, { error: 'Authentication required', message: 'Please authenticate to access this resource' });
    }
    const isPrivileged =
      user.orgRole === OrgRole.OWNER ||
      user.orgRole === OrgRole.ADMIN ||
      user.role === WorkspaceRole.OWNER ||
      user.role === WorkspaceRole.ADMIN;
    if (!isPrivileged) {
      throw new ContractError(403, {
        error: 'Admin or owner access required',
        message: 'This endpoint requires administrator or owner privileges',
      });
    }
  };
}

/**
 * The route ACL (`aclMiddleware.checkAccess`): the logged-in user, as stored, may use this
 * method and path (`aclService.checkAccess` decides by the resource named in the path). Same
 * answers: 403 `Unauthorized` with the reason, 500 when the check itself fails.
 */
export function routeAcl(): AccessCheck<void> {
  return async ({ user, route }) => {
    const refuse = (message: string) => new ContractError(403, { error: 'Unauthorized', message });
    if (!user) throw refuse('User not authenticated - auth middleware should run first');
    try {
      const stored = await repositories.users.findById(user.id);
      if (!stored) throw refuse(`User with ID ${user.id} not found in database`);
      const access = await aclService.checkAccess(stored.id, route.method, route.path);
      if (!access.hasAccess) {
        logger.warn(`ACL denied access for user ${stored.id} (${stored.email}): ${access.reason}`);
        throw refuse(access.reason || 'Insufficient permissions');
      }
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('ACL middleware error:', error);
      throw new ContractError(500, { error: 'Internal Server Error', message: 'Failed to check permissions' });
    }
  };
}

/** The analytics routes need a workspace (`analyticsAuthMiddleware.requireWorkspaceContext`). */
export function analyticsWorkspace(): AccessCheck<void> {
  return async ({ user }) => {
    if (!user?.workspaceId) {
      throw new ContractError(400, {
        success: false,
        error: 'Workspace context is required for analytics',
        timestamp: new Date().toISOString(),
      });
    }
  };
}

/**
 * `authMiddleware.requireAdmin`, as it is: the logged-in user's `role` must be exactly 'admin'
 * (lowercase). Copied unchanged for the route that used it (POST /zero/fallback-config). Workspace
 * roles are uppercase (ADMIN / OWNER), so check who can pass before relying on it.
 */
export function legacyRequireAdmin(): AccessCheck<void> {
  return async ({ user }) => {
    if (!user) {
      throw new ContractError(401, { error: 'Authentication required', message: 'Please authenticate to access this resource' });
    }
    if ((user.role as string) !== 'admin') {
      throw new ContractError(403, { error: 'Admin access required', message: 'This endpoint requires admin privileges' });
    }
  };
}

/**
 * Organization creation is turned on for this deployment (`requireOrgCreationEnabled`): 403
 * otherwise. Typed routes check access after the login, so a caller without one gets 401 first.
 */
export function orgCreationEnabled(): AccessCheck<void> {
  return async () => {
    if (!config.enableOrgCreation) throw new ContractError(403, { error: 'Organization creation is disabled', code: 'ORG_CREATION_DISABLED' });
  };
}

/**
 * An organization or workspace admin or owner, or anyone granted `requiredAccess` on the resource,
 * as `authorizePrivilegedOrResource` (commit analysis: RELEASE-MANAGER).
 */
export function privilegedOrResource(resourceName: string, requiredAccess: AccessType): AccessCheck<void> {
  return async ({ user }) => {
    if (!user) {
      throw new ContractError(401, { error: 'Authentication required', message: 'Please authenticate to access this resource' });
    }
    const isPrivileged =
      user.orgRole === OrgRole.OWNER ||
      user.orgRole === OrgRole.ADMIN ||
      user.role === WorkspaceRole.OWNER ||
      user.role === WorkspaceRole.ADMIN;
    if (isPrivileged) return;
    try {
      const resource = await prisma.resource.findUnique({ where: { name: resourceName } });
      if (resource && (await repositories.resourceAccess.hasAccess(user.id, resource.id, requiredAccess))) return;
    } catch (error) {
      logger.error('Authorization error:', error);
      throw new ContractError(500, { error: 'Internal Server Error', message: 'An error occurred during authorization' });
    }
    throw new ContractError(403, {
      error: 'Admin or owner access required',
      message: 'This endpoint requires administrator or owner privileges',
    });
  };
}
