import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';
import { derive } from '../../../core/extractors.js';
import { guestCallKeyBox, p256PublicKey } from '../calls/credentials.js';

// ── Public call lobby (/call-lobby): external (guest) participants of a call ──
//
// Every `/:externalId...` route except resolve-internal runs the call-session access check
// (backend api/call-lobby/callLobby.access.ts), which may answer before the handler:
// 404 `{ error: 'Call not found' }`, 200 `{ status: 'ended' }` (call no longer joinable),
// 500 `{ error }`; the chat/participants/recording routes also 403 a guest who is not admitted.

const dateish = z.union([z.date(), z.string()]);

const externalIdParams = z.object({ externalId: z.string() });

/** The per-call guest session cookie (`ext_call_<externalId>`). */
const guestCookie = 'ext_call_*';

const callMessage = z.object({
  workspaceId: z.string(),
  channelConnectId: z.string().nullable(),
  id: z.string(),
  callId: z.string(),
  participantId: z.string(),
  /** Sealed (CallMessage.message): opened as the answer goes out. */
  message: unreadableString(),
  createdAt: dateish,
  displayName: z.string(),
  isExternal: z.boolean(),
});

/** `/call-lobby`: the guest lobby of a call, addressed by the call's externalId. Key order is the mount order. */
export const callLobby = route('/call-lobby', {
  /**
   * Opaque routing probe (not behind the call session): `internal` only with a valid
   * workspace cookie for the call's workspace. Refusal: 500 `{ result: 'external' }`.
   */
  resolveInternal: {
    method: 'POST',
    path: '/:externalId/resolve-internal',
    params: externalIdParams,
    response: z.union([
      z.object({ result: z.literal('internal'), workspaceId: z.string() }),
      z.object({ result: z.literal('needs-refresh') }),
      z.object({ result: z.literal('external') }),
    ]),
    cookies: ['xyne_last_workspace'],
  },
  /** Safe call metadata for the pre-join page; `hasSession`/`displayName` when the guest cookie is valid. */
  info: {
    method: 'GET',
    path: '/:externalId',
    params: externalIdParams,
    response: z.object({
      /** Sealed (Call.title): opened as the answer goes out. */
      title: unreadableString().nullable(),
      callType: z.string(),
      status: z.string(),
      participantCount: z.number(),
      hasSession: z.literal(true).optional(),
      displayName: z.string().nullable().optional(),
    }),
    cookies: [guestCookie],
  },
  /**
   * Ask to join (201 `{ participantId }` and the guest cookie), or restore an existing session.
   * `publicKey`: the guest's P-256 public key (base64 raw) the host locks the call key to.
   */
  request: {
    method: 'POST',
    path: '/:externalId/request',
    params: externalIdParams,
    // The handler checks displayName itself (400 `{ error }`).
    body: z.object({ displayName: z.unknown().optional(), publicKey: p256PublicKey.optional() }),
    response: z.object({
      skipApproval: z.boolean().optional(),
      participantId: z.string().optional(),
    }),
    cookies: [guestCookie],
  },
  /** The guest's admission status. */
  status: {
    method: 'GET',
    path: '/:externalId/status',
    params: externalIdParams,
    response: z.object({ response: z.string().nullable() }),
    cookies: [guestCookie],
  },
  /**
   * Join as an admitted guest: a LiveKit token and, on encrypted calls, the media key
   * (`keyBox` on service-keyed calls: only the guest's private key opens it).
   */
  join: {
    method: 'POST',
    path: '/:externalId/join',
    params: externalIdParams,
    response: z.object({
      token: z.string(),
      serverUrl: z.string(),
      externalId: z.string(),
      callType: z.string(),
      participantId: z.string(),
      encryption: z
        .object({ key: z.string().optional(), encryptedKey: z.string().optional(), keyBox: guestCallKeyBox.optional() })
        .optional(),
    }),
    cookies: [guestCookie],
  },
  /** Rejoin after a disconnect. */
  rejoin: {
    method: 'POST',
    path: '/:externalId/rejoin',
    params: externalIdParams,
    response: z.object({
      skipApproval: z.boolean(),
      participantId: z.string().optional(),
    }),
    cookies: [guestCookie],
  },
  /** Post a chat message as an admitted guest (201). */
  sendMessage: {
    method: 'POST',
    path: '/:externalId/messages',
    params: externalIdParams,
    // Sealed: the gateway encrypts it for the guest. The handler decides on its facts (400 `{ error }`).
    body: z.object({ message: unreadableString() }),
    sourceToDerived: { message: { textIsEmpty: derive.textIsEmpty, rawLength: derive.rawLength } },
    response: callMessage,
    cookies: [guestCookie],
  },
  /** The call's chat messages, oldest first. */
  messages: {
    method: 'GET',
    path: '/:externalId/messages',
    params: externalIdParams,
    query: z.object({ limit: z.string().optional(), before: z.string().optional() }),
    response: z.object({ messages: z.array(callMessage) }),
    cookies: [guestCookie],
  },
  /** Participants who are in, or asking to join, the call. */
  participants: {
    method: 'GET',
    path: '/:externalId/participants',
    params: externalIdParams,
    response: z.object({
      participants: z.array(
        z.object({
          id: z.string(),
          userId: z.string(),
          displayName: z.string(),
          isExternal: z.boolean(),
          response: z.string().nullable(),
        }),
      ),
    }),
    cookies: [guestCookie],
  },
  /** The call's active recording, if any. */
  recordingState: {
    method: 'GET',
    path: '/:externalId/recording-state',
    params: externalIdParams,
    response: z.object({
      activeRecording: z
        .object({
          recordingId: z.string(),
          startedBy: z.string(),
          startedByName: z.string().nullable(),
          startedAt: z.number(),
          recordingType: z.string(),
        })
        .nullable(),
    }),
    cookies: [guestCookie],
  },
});
