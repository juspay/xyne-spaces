import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── The transcription agent (/internal/transcription-agent): `x-api-key` login. ─────────────
// The call agent's requests (apps/call-agent-backend), each for the call named in the URL but
// `worker-token`, which is for the agent itself. The call routes but `session` also need the token
// `session` gave (`x-agent-session`), else 403.
// The agent's key is shared across tenants, so every call route first resolves the call (404
// `{ success: false, error: 'Call not found' }`) and acts in its workspace. The request is
// checked by the handlers themselves, after that lookup, so its parts are open here. Refusals
// are `{ success: false, error }`.

const callId = z.object({ callId: z.string() });

/** `/transcription-agent/:callId/...`. Key order is the mount order. */
export const transcriptionAgent = route('/transcription-agent', {
  /**
   * For the call agent (apps/call-agent-backend) to register with LiveKit as a worker: a token that
   * allows only that, for minutes, so the agent holds no LiveKit key. Not about a call. `no-store`.
   */
  workerToken: {
    method: 'POST',
    path: '/worker-token',
    response: z.object({ success: z.literal(true), token: z.string() }),
  },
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
      /**
       * Sent as `x-scope-token` with the agent's caption, state and transcript requests for this call.
       * Valid for about fifteen minutes: refresh it with `scopeToken`.
       */
      scopeToken: z.string(),
    }),
  },
  /**
   * A fresh `x-scope-token` token for the agent's caption, state and transcript requests for this call,
   * valid for about fifteen minutes. Allowed after the call ends (the agent stores the transcript
   * then); the agent session bounds it. `no-store`.
   */
  scopeToken: {
    method: 'POST',
    path: '/:callId/scope-token',
    params: callId,
    response: z.object({ success: z.literal(true), scopeToken: z.string() }),
  },
});
