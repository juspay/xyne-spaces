import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── The transcription agent (/internal/transcription-agent): `x-api-key` login. ─────────────
// The call agent's requests (apps/call-agent-backend), each for the call named in the URL. All but
// `session` also need the token `session` gave (`x-agent-session`), else 403.
// The agent's key is shared across tenants, so every route first resolves the call (404
// `{ success: false, error: 'Call not found' }`) and acts in its workspace. The request is
// checked by the handlers themselves, after that lookup, so its parts are open here. Refusals
// are `{ success: false, error }`.

const callId = z.object({ callId: z.string() });

/** `/transcription-agent/:callId/...`. Key order is the mount order. */
export const transcriptionAgent = route('/transcription-agent', {
  /**
   * The transcript file is uploaded (optional boolean `hasTranscript`): processes it. A sealed
   * transcript comes with `sealed: { path, identifiedPath?, wrappedKey, stats }`: where the
   * sealed object is, and its counts (no content).
   */
  transcriptReady: {
    method: 'POST',
    path: '/:callId/transcript-ready',
    params: callId,
    body: z.unknown(),
    response: z.object({ success: z.literal(true), message: z.string() }),
  },
  /**
   * The call for an agent job, before it joins the room (`publicKey`, `dispatchId`). The agent carries
   * the answer and opens none of it: the call key for the media service, the recogniser for the
   * egress proxy, and the encryption service's own grant. Every answer after the call lookup is
   * `Cache-Control: no-store`.
   */
  session: {
    method: 'POST',
    path: '/:callId/session',
    params: callId,
    body: z.unknown(),
    response: z.object({
      success: z.literal(true),
      encrypted: z.boolean(),
      /** Sent back as `x-agent-session` with every later request for this call; without it they are 403. */
      sessionToken: z.string(),
      mediaKey: z.string(),
      sttTarget: z.string(),
      grant: z.string(),
    }),
  },
});
