import { route } from '../../enc-contracts/api-route.js';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';
import { z } from 'zod';

const dateish = z.union([z.date(), z.string()]);

// User and group access management (dashboard login + the URL ACL). The workspace-scoped ones
// (user status, group update/delete/deactivate/reactivate, group membership) stay untyped.

const userRow = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  picture: z.string().nullable(),
  authProvider: z.string(),
  providerUserId: z.string(),
  status: z.string(),
  userType: z.string(),
  metadata: z.unknown(),
  displayName: z.string().nullable(),
  workspaceId: z.string(),
  role: z.string(),
  orgMemberId: z.string(),
  leftAt: dateish.nullable(),
  createdAt: dateish,
  updatedAt: dateish,
  statusEmoji: z.string().nullable(),
  statusContent: unreadableString().nullable(),
  statusExpiryAt: dateish.nullable(),
  lastActiveAt: dateish.nullable(),
  notificationsPausedUntil: dateish.nullable(),
  assignmentUnavailableUntil: dateish.nullable(),
  calendarVisibility: z.string(),
  activityStatus: z.string().nullable(),
});
const userGroupRow = z.object({
  id: z.string(),
  name: z.string(),
  metadata: z.unknown(),
  workspaceId: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
  alias: z.string().nullable(),
  description: z.string().nullable(),
  autoRotationEnabled: z.boolean(),
  rotationInterval: z.string().nullable(),
  rotationStartDate: dateish.nullable(),
  reassignOnUnavailable: z.boolean().nullable(),
  maxWorkload: z.number().nullable(),
  createdBy: z.string().nullable(),
  isActive: z.boolean(),
});
const resourceRow = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), createdAt: dateish, updatedAt: dateish });
const accessRow = z.object({
  id: z.string(),
  workspaceId: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
  groupId: z.string().nullable(),
  userId: z.string().nullable(),
  resourceId: z.string(),
  accessType: z.string(),
  user: userRow.nullable(),
  userGroup: userGroupRow.nullable(),
  resource: resourceRow,
});
const accessLevel = z.enum(['ADMIN', 'READ', 'WRITE']);

/**
 * Grant / revoke changes. Each change is checked by the controller; a bad or refused one is
 * reported in `results.failed` and the others still apply.
 */
const accessChange = z.object({ resourceName: z.string().optional(), accessType: z.string().optional(), action: z.string().optional() });
const changeResults = z.object({
  message: z.string(),
  results: z.object({ successful: z.array(z.string()), failed: z.array(z.object({ resourceName: z.string(), error: z.string() })) }),
});
const groupSummary = z.object({
  id: z.string(),
  name: z.string(),
  alias: z.string().nullable(),
  description: z.string().nullable(),
  userCount: z.number(),
  createdAt: dateish,
  updatedAt: dateish,
});
const id = z.object({ id: z.string().min(1) });

/** `/user-management`: user and group access. Key order is the mount order. */
const groupAndUser = z.object({ groupId: z.string(), userId: z.string() });
const message = z.object({ message: z.string() });

export const userManagement = route('/user-management', {
  /**
   * The workspace directory, a page at a time: the same answer as `GET /users` (`limit` 1-400,
   * default 10; `offset`, default 0; the handler answers its own 400s), behind the URL ACL.
   */
  users: {
    method: 'GET',
    path: '/users',
    query: z.object({ limit: z.unknown().optional(), offset: z.unknown().optional() }),
    response: z.object({
      data: z.array(z.object({ id: z.string(), name: z.string(), picture: z.string().nullable(), status: z.string() })),
      pagination: z.object({ page: z.number(), pageSize: z.number(), total: z.number(), totalPages: z.number() }),
    }),
  },
  userAccess: {
    method: 'GET',
    path: '/users/:id/access',
    params: id,
    response: z.object({
      user: userRow.nullable(),
      directAccess: z.array(accessRow),
      groupAccess: z.array(accessRow),
      combinedResources: z.array(z.object({ resourceName: z.string(), accessType: accessLevel, source: z.enum(['direct', 'group']) })),
    }),
  },
  updateUserAccess: {
    method: 'PUT',
    path: '/users/:id/access',
    params: id,
    body: z.object({ resourceAccess: z.array(accessChange) }),
    response: changeResults,
  },
  resources: { method: 'GET', path: '/resources', response: z.object({ data: z.array(resourceRow) }) },
  permissions: {
    method: 'GET',
    path: '/permissions',
    /** The caller's own, direct and group-inherited. */
    response: z.object({ success: z.literal(true), permissions: z.array(z.object({ resourceName: z.string(), accessType: accessLevel })) }),
  },
  groups: { method: 'GET', path: '/groups', response: z.object({ data: z.array(groupSummary) }) },
  group: {
    method: 'GET',
    path: '/groups/:id',
    params: id,
    response: groupSummary.extend({ users: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), status: z.string() })) }),
  },
  createGroup: {
    method: 'POST',
    path: '/groups',
    body: z.object({
      name: z.string().refine((value) => value.trim().length > 0, 'Group name is required and must be a non-empty string'),
      alias: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
    }),
    response: groupSummary,
  },
  groupPermissions: {
    method: 'GET',
    path: '/groups/:id/permissions',
    params: id,
    response: z.object({
      group: z.object({ id: z.string(), name: z.string(), description: z.string().nullable() }),
      permissions: z.array(
        z.object({
          id: z.string(),
          resourceName: z.string(),
          resourceDescription: z.string().nullable(),
          accessType: z.string(),
          createdAt: dateish,
          updatedAt: dateish,
        }),
      ),
    }),
  },
  updateGroupPermissions: {
    method: 'PUT',
    path: '/groups/:id/permissions',
    params: id,
    body: z.object({ permissions: z.array(accessChange) }),
    response: changeResults,
  },
  /** `status` is `ACTIVE` or `INACTIVE` (the handler answers its own 400 otherwise). */
  updateUserStatus: {
    method: 'PATCH',
    path: '/users/:id/status',
    params: id,
    body: z.object({ status: z.unknown().optional() }),
    response: z.object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      status: z.string(),
      createdAt: dateish,
      updatedAt: dateish,
    }),
  },
  /** Each field optional; the handler answers its own 400 for a wrong type or an empty name. */
  updateGroup: {
    method: 'PUT',
    path: '/groups/:id',
    params: id,
    body: z.object({ name: z.unknown().optional(), alias: z.unknown().optional(), description: z.unknown().optional() }),
    response: z.object({
      id: z.string(),
      name: z.string(),
      alias: z.string().nullable(),
      description: z.string().nullable(),
      createdAt: dateish,
      updatedAt: dateish,
    }),
  },
  deleteGroup: {
    method: 'DELETE',
    path: '/groups/:id',
    params: id,
    response: message,
  },
  deactivateGroup: {
    method: 'PATCH',
    path: '/groups/:id/deactivate',
    params: id,
    response: message,
  },
  reactivateGroup: {
    method: 'PATCH',
    path: '/groups/:id/reactivate',
    params: id,
    response: message,
  },
  assignUserToGroup: {
    method: 'POST',
    path: '/groups/:groupId/users/:userId',
    params: groupAndUser,
    response: message,
  },
  /** The user goes back to the default group. */
  removeUserFromGroup: {
    method: 'DELETE',
    path: '/groups/:groupId/users/:userId',
    params: groupAndUser,
    response: message,
  },
});
