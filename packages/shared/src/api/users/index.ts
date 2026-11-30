import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── The caller's own profile and DMs (/users/...): dashboard login. ────────────────────
// Questionnaire, profile picture, voice signature, a DM's history preview and adding people to
// a DM. Listing/searching users, a user by id, and listing/creating DMs are not here.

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

/** `/users`: the caller's own profile and DMs, and a user's picture. Key order is the mount order (literal `/me/...` before `/:id/...`). */
export const users = route('/users', {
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
