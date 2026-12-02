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
const channelId = z.object({ channelId: z.string() });
const dateFrom = z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid date format' });
/** Which of the DM's history goes along when people are added. */
const historyScope = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }),
  z.object({ mode: z.literal('today'), from: dateFrom }),
  z.object({ mode: z.literal('beginning') }),
  z.object({
    mode: z.literal('custom'),
    from: dateFrom.refine((val) => Date.parse(val) <= Date.now(), { message: 'Cutoff date cannot be in the future' }),
  }),
]);
const historyPreviewEntry = z.object({
  conversationId: z.string(),
  /** Epoch milliseconds. */
  createdAt: z.number(),
  initialMessage: z.object({ senderId: z.string(), content: z.string(), senderName: z.string() }).nullable(),
  attachments: z.array(z.object({ id: z.string(), originalFilename: z.string() })),
});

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
  /** The handler answers its own 400s (`questionnaireType is required`, `payload must be an object`). */
  saveQuestionnaire: {
    method: 'POST',
    path: '/me/questionnaire',
    body: z.object({ questionnaireType: z.unknown().optional(), payload: z.unknown().optional() }),
    response: z.object({ id: z.string(), questionnaireType: z.string(), payload: z.unknown() }),
  },
  /** Multipart, one file `picture` (JPG, PNG or WebP, at most 5MB). */
  uploadPicture: {
    method: 'POST',
    path: '/me/picture',
    response: z.object({ picture: z.string() }),
  },
  removePicture: {
    method: 'DELETE',
    path: '/me/picture',
    response: z.object({ success: z.literal(true) }),
  },
  /** Multipart, one file `audio` (WAV/OGG/MP3/WebM/MP4, at most 50MB). */
  uploadVoiceSignature: {
    method: 'POST',
    path: '/me/voice-signature',
    response: z.object({ hasVoiceSignature: z.boolean() }),
  },
  deleteVoiceSignature: {
    method: 'DELETE',
    path: '/me/voice-signature',
    response: z.object({ success: z.literal(true) }),
  },
  /** `since` (epoch ms) and `limit` (1-50, default 20); values that are not numbers are ignored. */
  dmHistoryPreview: {
    method: 'GET',
    path: '/me/dms/:channelId/history-preview',
    params: channelId,
    query: z.object({ since: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({ conversations: z.array(historyPreviewEntry), total: z.number() }),
  },
  /** 201 when a new group DM was made, 200 when the people went into an existing one. */
  addDmParticipants: {
    method: 'POST',
    path: '/me/dms/:channelId/add',
    params: channelId,
    body: z
      .object({
        userIds: z.array(z.string().min(1)).min(1, { message: 'At least one user is required' }),
        historyScope: historyScope.optional(),
        /** @deprecated use historyScope */
        includeHistory: z.boolean().optional(),
      })
      .refine((data) => data.historyScope !== undefined || data.includeHistory !== undefined, {
        message: 'historyScope is required',
        path: ['historyScope'],
      }),
    response: z.object({
      channelId: z.string(),
      isExisting: z.boolean(),
      participantsAdded: z.number(),
      conversationsMoved: z.number().optional(),
      message: z.string(),
    }),
  },
  /** The user's profile picture, as an inline image. */
  picture: {
    method: 'GET',
    path: '/:id/picture',
    params: z.object({ id: z.string() }),
    file: true,
    response: z.never(),
  },
});
