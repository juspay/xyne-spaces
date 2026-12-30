import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { CalendarVisibility } from '../../enums.js';
import { claw } from './claw/index.js';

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
  // Message.content and MessageAttachment.originalFilename are sealed.
  initialMessage: z.object({ senderId: z.string(), content: unreadableString(), senderName: z.string() }).nullable(),
  attachments: z.array(z.object({ id: z.string(), originalFilename: unreadableString() })),
});

export const users = route('/users', {
  claw,
  /** The workspace directory, a page at a time: `limit` 1-400 (default 10), `offset` (default 0). The handler answers its own 400s. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ limit: z.unknown().optional(), offset: z.unknown().optional() }),
    response: z.object({
      data: z.array(z.object({ id: z.string(), name: z.string(), picture: z.string().nullable(), status: z.string() })),
      pagination: z.object({ page: z.number(), pageSize: z.number(), total: z.number(), totalPages: z.number() }),
    }),
  },
  /** The caller's DM and group DM channels, most recently active first. */
  dms: {
    method: 'GET',
    path: '/me/dms',
    response: z.object({ channels: z.array(z.record(z.string(), z.unknown())), total: z.number() }),
  },
  /**
   * Opens a DM (one other person), a group DM (2-9 others) or the self-DM, optionally with a
   * first or forwarded message: 201 when new, 200 when it already existed. The handler checks
   * the fields itself (its own 400s).
   */
  createDm: {
    method: 'POST',
    path: '/me/dms',
    body: z.object({
      participantIds: z.unknown().optional(),
      message: unreadableString().optional(),
      forwardedMessage: z.object({ originalMessageId: z.unknown().optional(), optionalMessage: unreadableString().optional() }).optional(),
      silent: z.unknown().optional(),
    }),
    sourceToDerived: {
      message: {
        textIsEmpty: derive.textIsEmpty,
        textLength: derive.textLength,
        userIds: derive.userIds,
        groupIds: derive.groupIds,
        handles: derive.handles,
        mentionsChannel: derive.mentionsChannel,
        mentionsHere: derive.mentionsHere,
      },
      'forwardedMessage.optionalMessage': {
        textIsEmpty: derive.textIsEmpty,
        userIds: derive.userIds,
        groupIds: derive.groupIds,
        handles: derive.handles,
        mentionsChannel: derive.mentionsChannel,
        mentionsHere: derive.mentionsHere,
      },
    },
    // The first message's text is sealed (sendInitialMessage / sendForwardedMessage hand it back as is).
    response: z
      .object({
        initialConversation: z
          .object({
            initialMessage: z.object({ content: unreadableString() }).catchall(z.unknown()).optional(),
            forwardedMessage: z.object({ content: unreadableString() }).catchall(z.unknown()).optional(),
          })
          .catchall(z.unknown())
          .nullable()
          .optional(),
      })
      .catchall(z.unknown()),
  },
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
          statusContent: unreadableString().nullable(),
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
              // A canvas title is sealed, so every entity name goes out as one (composed on the server).
              entityName: unreadableString(),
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
  /** Multipart, one file `picture` (JPG, PNG or WebP, at most 5MB); no text fields. */
  uploadPicture: {
    method: 'POST',
    path: '/me/picture',
    body: z.object({}),
    response: z.object({ picture: z.string() }),
  },
  removePicture: {
    method: 'DELETE',
    path: '/me/picture',
    response: z.object({ success: z.literal(true) }),
  },
  /** Multipart, one file `audio` (WAV/OGG/MP3/WebM/MP4, at most 50MB); no text fields. */
  uploadVoiceSignature: {
    method: 'POST',
    path: '/me/voice-signature',
    body: z.object({}),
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
