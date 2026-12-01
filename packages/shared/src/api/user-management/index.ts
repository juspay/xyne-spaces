import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── User and group administration (/user-management/...): dashboard login and the route ACL. ──
// A user's status, and a group's details, lifecycle and members. Access, resources, permissions
// and the group reads are not here.

const dateish = z.union([z.date(), z.string()]);
const id = z.object({ id: z.string() });
const groupAndUser = z.object({ groupId: z.string(), userId: z.string() });
const message = z.object({ message: z.string() });

/** `/user-management`: user status and group administration. Key order is the mount order. */
export const userManagement = route('/user-management', {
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
