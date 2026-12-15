import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── The transcription agent (/internal/transcription-agent): `x-api-key` login. ─────────────
// The Python transcription agent's webhooks and tool calls, each for the call named in the URL.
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
    }),
  },
  /**
   * An "@xyne" question asked in a Meet bot's chat (MEET_CHAT_ANSWERS_ENABLED): `questionId` (the
   * chat message's id) and `ask`, the agent's document sealed under the call's transcript key
   * (base64 file container: the question and the meeting so far), which the backend cannot open.
   * The answer comes back sealed for the agent alone (`XT1.` value under the same key), through the
   * egress proxy. Refusals: 403 off, 409 already asked, 429 too many, 503 no gateway.
   */
  meetChatAnswer: {
    method: 'POST',
    path: '/:callId/meet-chat-answer',
    params: callId,
    body: z.unknown(),
    response: z.object({ success: z.literal(true), answer: z.string() }),
  },
  /** Tickets assigned to `userId` (a participant of the call); optional `status`, `limit` (≤ 50). */
  myTickets: {
    method: 'GET',
    path: '/:callId/my-tickets',
    params: callId,
    query: z.object({ userId: z.unknown().optional(), status: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), tickets: z.array(z.record(z.string(), z.unknown())), count: z.number() }),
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
