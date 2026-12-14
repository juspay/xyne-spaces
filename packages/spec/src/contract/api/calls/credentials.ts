import { z } from 'zod';

// ── What starting and joining a call take and answer: /calls/initiate, /calls/join and their
// Claw copies (/calls/claw/initiate, /calls/claw/join). One handler (CallController.initiate /
// join) serves both, so both contracts use these. The bodies are checked by the handler: the
// fields are declared loosely here (null, or any other value the clients send, reaches it).

/** POST /calls/initiate: a call in a channel (or a DM with `invitedUserIds`), or a headless recording. */
export const callInitiateBody = z.object({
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
});

/**
 * A guest's call key on a call keyed by the encryption service, locked by the host's browser to
 * the guest's public key (P-256 ECDH -> HKDF-SHA256 -> AES-256-GCM, room name as AAD). All base64.
 */
export const guestCallKeyBox = z.object({
  ephemeralPublicKey: z.string().min(1),
  nonce: z.string().min(1),
  ciphertext: z.string().min(1),
});

/** POST /calls/join: the call's external id. */
export const callJoinBody = z.object({ callId: z.unknown().optional() });

/**
 * Initiate / join: the LiveKit credentials, or `pending: true` when the caller waits in the admit
 * queue. `encryption` (the media key) only for an end-to-end encrypted call; the answer is then
 * sent with `Cache-Control: no-store`. `key` is a derived key (base64), `encryptedKey` a key the
 * encryption service issued, already encrypted to the caller's transit key.
 */
export const callCredentials = z.object({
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
