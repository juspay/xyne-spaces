import { route } from '../../../core/api-route.js';
import { z } from 'zod';

const dateish = z.union([z.date(), z.string()]);

/** `/user-groups`: creating a group. Key order is the mount order. */
export const userGroups = route('/user-groups', {
  // Creating a user group (USER-GROUPS admin). Listing and reading groups are Zero queries.
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      name: z.string().min(1, 'Name is required'),
      alias: z.string().nullable().optional(),
      description: z.string().optional(),
      metadata: z.unknown().optional(),
      userIds: z.array(z.string().min(1, 'All user IDs must be valid strings')).optional(),
      userRoleUpdates: z.record(z.string(), z.string()).optional(),
    }),
    response: z.object({
      id: z.string(),
      name: z.string(),
      workspaceId: z.string(),
      alias: z.string().nullable(),
      description: z.string().nullable(),
      metadata: z.unknown(),
      autoRotationEnabled: z.boolean(),
      rotationInterval: z.string().nullable(),
      rotationStartDate: dateish.nullable(),
      reassignOnUnavailable: z.boolean().nullable(),
      maxWorkload: z.number().nullable(),
      createdAt: dateish,
      updatedAt: dateish,
      createdBy: z.string().nullable(),
      isActive: z.boolean(),
    }),
  },
  assignmentQueue: {
    method: 'GET',
    path: '/:userGroupId/assignment-queue',
    params: z.object({ userGroupId: z.string().min(1) }),
    response: z.object({
      total: z.number(),
      items: z.array(z.object({ ticketId: z.string(), queuedAt: z.number() })),
    }),
  },
});
