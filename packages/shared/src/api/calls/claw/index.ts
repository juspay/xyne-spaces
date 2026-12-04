import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Calls for Claw (/calls/claw): the dashboard's call routes still on Express, app login ──
// The same logic as /calls/initiate, /calls/join, /calls/:callId/leave, the downloads and the
// whiteboard save (CallController), and /calls/backgrounds/:id/image (callBackgroundController).
// The bodies are checked by the handlers, as on those routes: fields are declared loosely here.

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

/** `/calls/claw`. Key order is the mount order: the literal paths before `/:callId/...`. */
export const claw = route('/claw', {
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
