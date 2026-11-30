import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { CalendarVisibility } from '../../zero/types.js';

const dateish = z.union([z.date(), z.string()]);

// The user directory (dashboard login). Guest management needs a workspace admin or owner
// (checked by the controller). The DM, picture, voice-signature and questionnaire routes stay untyped.

const pagination = z.object({ page: z.number(), pageSize: z.number(), total: z.number(), totalPages: z.number() });
const userGroupSummary = z.object({ id: z.string(), name: z.string(), alias: z.string().nullable(), description: z.string().nullable() });

/**
 * `/users`: the user directory. Key order is the mount order: the fixed paths come before
 * `/:id`, as in routes/users.ts.
 */
export const users = route('/users', {
  search: {
    method: 'GET',
    path: '/search',
    query: z.object({ q: z.string().optional(), limit: z.string().optional(), offset: z.string().optional() }),
    response: z.object({
      data: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          email: z.string(),
          picture: z.string().nullable(),
          displayName: z.string().nullable(),
          status: z.string(),
          userType: z.string(),
          authProvider: z.string(),
          workspaceId: z.string(),
          role: z.string(),
          orgMemberId: z.string(),
          leftAt: dateish.nullable(),
          statusEmoji: z.string().nullable(),
          statusContent: z.string().nullable(),
          statusExpiryAt: dateish.nullable(),
          lastActiveAt: dateish.nullable(),
          notificationsPausedUntil: dateish.nullable(),
          assignmentUnavailableUntil: dateish.nullable(),
          calendarVisibility: z.string(),
          activityStatus: z.string().nullable(),
          userGroups: z.array(userGroupSummary),
          createdAt: dateish,
          updatedAt: dateish,
        }),
      ),
      pagination,
    }),
  },
  guests: {
    method: 'GET',
    path: '/guests',
    response: z.object({
      data: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          email: z.string(),
          picture: z.string().nullable(),
          status: z.string(),
          createdAt: dateish,
          access: z.array(
            z.object({
              id: z.string(),
              accessibleEntityId: z.string(),
              accessibleEntityType: z.string(),
              entityName: z.string(),
              createdAt: dateish,
              invitedBy: z.string(),
              invitedByName: z.string().nullable(),
            }),
          ),
        }),
      ),
    }),
  },
  revokeGuestAccess: {
    method: 'DELETE',
    path: '/guests/:userId/access/:entityType/:entityId',
    params: z.object({ userId: z.string().min(1), entityType: z.string().min(1), entityId: z.string().min(1) }),
    response: z.object({ success: z.literal(true) }),
  },
  myAffinity: {
    method: 'GET',
    path: '/me/affinity',
    /** Personalisation weights, keyed by bare channel / user id. */
    response: z.object({ channelWeights: z.record(z.string(), z.number()), userWeights: z.record(z.string(), z.number()) }),
  },
  calendarVisibility: {
    method: 'PATCH',
    path: '/me/calendar-visibility',
    body: z.object({ visibility: z.enum([CalendarVisibility.PUBLIC, CalendarVisibility.PRIVATE]) }),
    response: z.object({ success: z.literal(true), calendarVisibility: z.enum([CalendarVisibility.PUBLIC, CalendarVisibility.PRIVATE]) }),
  },
  get: {
    method: 'GET',
    path: '/:id',
    params: z.object({ id: z.string().min(1) }),
    response: z.object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      picture: z.string().nullable(),
      status: z.string(),
      userGroups: z.array(userGroupSummary),
      createdAt: dateish,
      updatedAt: dateish,
    }),
  },
});
