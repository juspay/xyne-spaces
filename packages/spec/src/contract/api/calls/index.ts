import { route } from '../../../core/api-route.js';
import { unreadableFile } from '../../../core/unreadable-file.js';
import { z } from 'zod';
import { callsAdmin } from './admin/index.js';
import { backgrounds } from './backgrounds/index.js';
import { call } from './call/index.js';
import { chat } from './chat/index.js';
import { claw } from './claw/index.js';
import { callCredentials, callInitiateBody, callJoinBody } from './credentials.js';
import { recordings } from './recordings/index.js';
import { schedule } from './schedule/index.js';
import { series } from './series/index.js';
import { user } from './user/index.js';

/**
 * `/calls`: calls. The literal paths (`/claw`, `/admin`, `/series`, `/schedule`, `/initiate`, `/join`, ...) come before `call`'s
 * `/:callId/...`; the call file answers (transcript and recording downloads, background images) and
 * the whiteboard upload are typed here too. Key order is the mount order.
 */
export const calls = route('/calls', {
  claw,
  admin: callsAdmin,
  series,
  schedule,
  recordings,
  backgrounds,
  chat,
  user,
  /**
   * Start a call in a channel (or a DM with `invitedUserIds`), or a headless recording; joins the
   * channel's running call. Answers the LiveKit credentials and, for an encrypted call, its media key.
   */
  initiate: {
    method: 'POST',
    path: '/initiate',
    body: callInitiateBody,
    response: callCredentials,
  },
  /**
   * Join a call by its external id. Workspace-scoped: the call link is the invitation, so anyone in
   * the call's workspace may join, invited or not (the handler checks the workspace itself).
   */
  join: {
    method: 'POST',
    path: '/join',
    body: callJoinBody,
    response: callCredentials,
  },
  call,
  /** A preset background image (`?variant=thumb` for the thumbnail), streamed from storage. */
  backgroundImage: {
    method: 'GET',
    path: '/backgrounds/:id/image',
    // Any id: one that is not a UUID answers 404 like an unknown one.
    params: z.object({ id: z.string() }),
    // Only `variant=thumb` picks the thumbnail; anything else is the full image.
    query: z.object({ variant: z.unknown().optional() }),
    response: z.never(),
    stream: true,
  },
  /** The call's formatted transcript as a .txt download. */
  downloadTranscript: {
    method: 'GET',
    path: '/:callId/download-transcript',
    params: z.object({ callId: z.string() }),
    response: z.never(),
    file: true,
  },
  /** The call's latest uploaded recording (mp4 stream). */
  downloadRecording: {
    method: 'GET',
    path: '/:callId/download-recording',
    params: z.object({ callId: z.string() }),
    response: z.never(),
    file: true,
  },
  /** One in-call recording (mp4 stream). */
  downloadCallRecording: {
    method: 'GET',
    path: '/:callId/recordings/:recordingId/download',
    params: z.object({ callId: z.string(), recordingId: z.string() }),
    response: z.never(),
    file: true,
  },
  /** Saves an in-call whiteboard page (multipart `file`, a PNG up to 15 MB) as a call thread reply. */
  saveWhiteboard: {
    method: 'POST',
    path: '/:callId/save-whiteboard',
    params: z.object({ callId: z.string() }),
    // Multipart text fields, checked by the handler (SaveWhiteboardAttachmentSchema).
    body: z
      .object({
        pageId: z.unknown().optional(),
        pageLabel: z.unknown().optional(),
        pageOrder: z.unknown().optional(),
        width: z.unknown().optional(),
        height: z.unknown().optional(),
        file: unreadableFile(),
      })
      .optional(),
    response: z.object({
      success: z.literal(true),
      attachmentId: z.string(),
      alreadyExists: z.literal(true).optional(),
      pageId: z.string().optional(),
    }),
  },
});
