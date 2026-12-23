import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// ─── The transcription agent (/internal/transcription-agent): `x-api-key` login. ─────────────
// The Python transcription agent's webhooks and tool calls, each for the call named in the URL.
// The agent's key is shared across tenants, so every route for a call first resolves it (404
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
   * The call key for an agent job before it joins the room (`publicKey`, `dispatchId`, optional
   * `transitKeyVersion`): service-encrypted (`encryptedKey`) or sealed to the job's key
   * (`sealedKey`). Every answer after the call lookup is `Cache-Control: no-store`.
   */
  session: {
    method: 'POST',
    path: '/:callId/session',
    params: callId,
    body: z.unknown(),
    response: z.object({
      success: z.literal(true),
      encrypted: z.boolean(),
      encryptedKey: z.string().optional(),
      sealedKey: z.object({ ephemeralPublicKey: z.string(), nonce: z.string(), ciphertext: z.string() }).optional(),
      /** TRANSCRIPT_SEALING_ENABLED: the call's transcript key, a grant only the agent's pinned key opens. */
      // `wrappedKeyBase64`: the wrapped key (storage ciphertext, opened only by the encryption
      // service) as base64, so the answer step does not take it for stored data to convert.
      transcriptKey: z.object({ wrappedKeyBase64: z.string(), grant: z.string(), keyVersion: z.number() }).optional(),
      /**
       * For xyne-transcriber's dispatches, instead of the keys above: the call for the split pipeline's other services.
       * The call agent carries them and opens none: the call key for the media service, the recogniser
       * for the egress proxy, and the encryption service's own grant.
       */
      mediaKey: z.string().optional(),
      sttTarget: z.string().optional(),
      grant: z.string().optional(),
    }),
  },
  /** Tickets assigned to `userId` (a participant of the call); optional `status`, `limit` (≤ 50). */
  myTickets: {
    method: 'GET',
    path: '/:callId/my-tickets',
    params: callId,
    query: z.object({ userId: z.unknown().optional(), status: z.unknown().optional(), limit: z.unknown().optional() }),
    // A ticket's title and description are sealed (Ticket.title, Ticket.description).
    response: z.object({
      success: z.literal(true),
      tickets: z.array(z.looseObject({ title: unreadableString(), description: unreadableString() })),
      count: z.number(),
    }),
  },
  /** Active users whose name or email contains `q` (≥ 2 characters); optional `limit` (≤ 20), `excludeUserIds`. */
  searchUsers: {
    method: 'GET',
    path: '/:callId/search-users',
    params: callId,
    query: z.object({ q: z.unknown().optional(), limit: z.unknown().optional(), excludeUserIds: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      users: z.array(z.object({ id: z.string(), name: z.string(), email: z.string() })),
      count: z.number(),
    }),
  },
});
