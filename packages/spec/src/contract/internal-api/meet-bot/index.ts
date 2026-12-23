import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ── The Xyne Automatic Meet bot's callbacks (/internal/meet-bot) ──
// apps/meet-bot reports on a session the backend started (services/meetBotService.ts). Cluster-only
// (/internal, not under /api); its login is the controller's: the bot's key (x-meet-bot-key) and
// the session's own callback token (Authorization: Bearer), so a bot can only act on a session it
// was given.

const sessionParams = z.object({ sessionId: z.string().min(1).max(128) });

/** Where the bot is with a meeting. */
export const meetBotSessionStatus = z.enum(['joining', 'waiting_room', 'in_call', 'ended', 'failed']);

/** `/meet-bot`. Key order is the mount order. */
export const meetBot = route('/meet-bot', {
  /** The bot's progress in the meeting; `reason` and `message` say why it ended or failed. */
  status: {
    method: 'POST',
    path: '/sessions/:sessionId/status',
    params: sessionParams,
    body: z.object({
      status: meetBotSessionStatus,
      reason: z.string().max(64).optional(),
      message: z.string().max(1000).optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
  /**
   * LiveKit credentials for the bot, once it is in the meeting: the room is made on the first
   * request. With `speaker`, a participant named after that person, so the transcript names them.
   *
   * The bot's call is end-to-end encrypted, and the answer carries its key for the bot alone: a
   * key from the encryption service encrypted to the bot's pinned key (`transitKeyVersion`, role
   * `meet-bot`) as `encryptedKey`, or a derived key sealed to `publicKey`, a one-time X25519 key
   * the bot makes for this request, as `sealedKey`. LiveKit never sees the key. No key, no answer.
   */
  livekit: {
    method: 'POST',
    path: '/sessions/:sessionId/livekit',
    params: sessionParams,
    body: z.object({
      speaker: z.object({ key: z.string().min(1).max(256), name: z.string().min(1).max(256) }).optional(),
      /** Base64 raw X25519 public key (32 bytes). */
      publicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
      /** The version of the bot's pinned transit key, when it has one. */
      transitKeyVersion: z.number().int().min(1).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      livekitUrl: z.string(),
      token: z.string(),
      encrypted: z.literal(true),
      /** Transit ciphertext (`ENC:v1|tk-N|…`) of `{"callId","key"}`, opened with the bot's key. */
      encryptedKey: z.string().optional(),
      /** A derived key sealed to `publicKey` (X25519, HKDF, AES-GCM with the room name as AAD). */
      sealedKey: z.object({ ephemeralPublicKey: z.string(), nonce: z.string(), ciphertext: z.string() }).optional(),
    }),
  },
  /**
   * Instead of `livekit`, before the bot joins: the call's ticket for the gateway's Meet relay, which
   * hears the meeting in the bot's place. Only the gateway can open it.
   */
  relay: {
    method: 'POST',
    path: '/sessions/:sessionId/relay',
    params: sessionParams,
    body: z.object({}),
    response: z.object({ success: z.literal(true), ticket: z.string() }),
  },
});
