import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallType } from '../../../enums.js';
import { clawPage, commaList, queryFlag } from '../../claw-query.js';

// ── Calls for Claw (/calls/claw): the dashboard's call routes still on Express, app login ──
// The same logic as /calls/initiate, /calls/join, /calls/:callId/leave, the downloads and the
// whiteboard save (CallController), and /calls/backgrounds/:id/image (callBackgroundController).
// The bodies are checked by the handlers, as on those routes: fields are declared loosely here.
// The list and the lookup read with the caller's call ACL and workspace.

const callParams = z.object({ callId: z.string().min(1) });

/**
 * Initiate / join: the LiveKit credentials, or `pending: true` when the caller waits in the admit
 * queue. `encryption` (the media key) only for an end-to-end encrypted call; the answer is then
 * sent with `Cache-Control: no-store`.
 */
const callCredentials = z.object({
  success: z.literal(true),
  pending: z.literal(true).optional(),
  token: z.string().optional(),
  livekitUrl: z.string().optional(),
  externalId: z.string().optional(),
  callId: z.string().optional(),
  roomLink: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  scopeType: z.string().nullable().optional(),
  notesCanvasId: z.string().optional(),
  detailedSummaryCanvasId: z.string().optional(),
  conversationId: z.string().optional(),
  encryption: z.object({ key: z.string().optional(), encryptedKey: z.string().optional() }).optional(),
});

const id = z.string().min(1).max(64);

/** Which calls: every filter given must match. */
const callFilters = {
  channelId: id.optional(),
  /** Any of these statuses, comma-separated. */
  status: commaList(10, z.enum(['PENDING', 'SCHEDULED', 'ACTIVE', 'IN_PROGRESS', 'ENDED', 'CANCELLED'])).optional(),
  callType: z.enum(CallType).optional(),
  callOrigin: z.enum(['CHANNEL', 'CONVERSATION', 'GOOGLE_CALENDAR', 'MICROSOFT_CALENDAR']).optional(),
  organizerId: id.optional(),
  createdByUserId: id.optional(),
  /** Calls someone else started; ignored with `createdByUserId`. */
  notCreatedByUserId: id.optional(),
  /** Calls this user is a participant of. */
  participantId: id.optional(),
  /** Started at or after. */
  startedFrom: z.coerce.date().optional(),
  /** Started at or before. */
  startedTo: z.coerce.date().optional(),
  isRecurring: queryFlag.optional(),
};

/** A call as Claw reads it, with its participants. */
const clawCall = z.object({
  id: z.string(),
  /** The id the call links and the transcript and recording routes take. */
  externalId: z.string(),
  /** Sealed (Call.title). */
  title: unreadableString().nullable(),
  description: z.string().nullable(),
  callType: z.string(),
  status: z.string(),
  channelId: z.string().nullable(),
  organizerId: z.string().nullable(),
  createdByUserId: z.string(),
  /** Sealed (Call.aiSummary). */
  aiSummary: unreadableString().nullable(),
  /** A transcript is stored: `transcript` (/:callId/download-transcript) reads it. */
  hasTranscript: z.boolean(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  startedAt: z.string(),
  lastActivityAt: z.string(),
  isRecurring: z.boolean(),
  recurrenceRule: z.string().nullable(),
  roomLink: z.string().nullable(),
  /** The call's Spaces thread (`metadata.conversationId`), when it has one. */
  conversationId: z.string().nullable(),
  participants: z.array(
    z.object({
      userId: z.string(),
      /** An external guest's name. */
      displayName: z.string().nullable(),
      isExternal: z.boolean(),
      /** The invitation's answer (INVITED, REQUESTED, ACCEPTED); null once declined or left. */
      response: z.string().nullable(),
      meetingStatus: z.string(),
    }),
  ),
});

/** The users the calls name (organizer, creator, participants) that the caller can see. */
const callUsers = z.array(z.object({ id: z.string(), name: z.string(), email: z.string() }));

/** `/calls/claw`. Key order is the mount order: the literal paths before `/:callId/...`. */
export const claw = route('/claw', {
  /** The calls the caller can see that match, latest activity first. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      ...callFilters,
      ...clawPage(100, 50, 10_000),
    }),
    response: z.object({ calls: z.array(clawCall), users: callUsers }),
  },
  /** Start a call in a channel (or a DM with `invitedUserIds`), or a headless recording; joins the channel's running call. */
  initiate: {
    method: 'POST',
    path: '/initiate',
    body: z.object({
      callType: z.unknown().optional(),
      channelId: z.unknown().optional(),
      invitedUserIds: z.unknown().optional(),
      isHeadless: z.unknown().optional(),
      sttModel: z.unknown().optional(),
      conversationId: z.unknown().optional(),
      artifactMessageId: z.unknown().optional(),
      sdlcLink: z.unknown().optional(),
      summaryModelPreference: z.unknown().optional(),
      recordingType: z.unknown().optional(),
      supportsEncryption: z.unknown().optional(),
    }),
    response: callCredentials,
  },
  /** Join a call by its external id; workspace-scoped, as the call link is the invitation. */
  join: {
    method: 'POST',
    path: '/join',
    body: z.object({ callId: z.unknown().optional() }),
    response: callCredentials,
  },
  /** A preset call background (`variant=thumb` for the thumbnail); refusals are JSON `{ error }`. */
  backgroundImage: {
    method: 'GET',
    path: '/backgrounds/:id/image',
    params: z.object({ id: z.string() }),
    query: z.object({ variant: z.unknown().optional() }),
    response: z.never(),
    file: true,
  },
  /** One call by its id or its externalId; 404 when the caller can see none. */
  get: {
    method: 'GET',
    path: '/:callId',
    params: callParams,
    response: z.object({ call: clawCall, users: callUsers }),
  },
  /**
   * A call's formatted transcript, as JSON (the dashboard's GET /calls/:callId/download-transcript
   * answers it as a text file). It is stored encrypted (object storage); through the transit proxy
   * `transcript` is encrypted for the proxy (encryptAnswer, sealed).
   */
  transcript: {
    method: 'GET',
    path: '/:callId/download-transcript',
    params: callParams,
    response: z.object({ transcript: z.string() }),
  },
  /** The call's most recent uploaded recording (audio/mp4 or video/mp4, as an attachment); refusals are JSON. */
  downloadRecording: {
    method: 'GET',
    path: '/:callId/download-recording',
    params: callParams,
    response: z.never(),
    file: true,
  },
  /** One recording of the call (audio/mp4 or video/mp4, as an attachment); refusals are JSON. */
  downloadCallRecording: {
    method: 'GET',
    path: '/:callId/recordings/:recordingId/download',
    params: z.object({ callId: z.string().min(1), recordingId: z.string().min(1) }),
    response: z.never(),
    file: true,
  },
  /** Save an in-call whiteboard page (multipart: the PNG as `file`, at most 15 MB); idempotent per page. */
  saveWhiteboard: {
    method: 'POST',
    path: '/:callId/save-whiteboard',
    params: callParams,
    body: z.object({
      pageId: z.unknown().optional(),
      pageLabel: z.unknown().optional(),
      pageOrder: z.unknown().optional(),
      width: z.unknown().optional(),
      height: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      attachmentId: z.string(),
      alreadyExists: z.literal(true).optional(),
      pageId: z.string().optional(),
    }),
  },
  /** Legacy leave: answers success; the LiveKit webhook handles the leave. */
  leave: {
    method: 'POST',
    path: '/:callId/leave',
    params: callParams,
    response: z.object({ success: z.literal(true) }),
  },
});
