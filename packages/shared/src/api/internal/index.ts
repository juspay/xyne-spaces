import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { sdlc } from './sdlc/index.js';
import { canvas } from './canvas/index.js';
import { transitProxy } from './transit-proxy/index.js';
import { appsChatActionResponseSchema } from '../apps/chat/index.js';

// ─── The S2S routes app.ts wrote inline (/internal/postAsUser, /internal/content/..., the ──────
// ─── Claw run callbacks): `x-s2s-key` must be INTERNAL_S2S_KEY or XYNE_CLAW_S2S_KEY, checked ───
// ─── by the controllers. Bodies are open here: the controllers check them as app.ts did, ───────
// ─── with the same answers. Their plaintext bodies are never logged. ────────────────────────────

const body = z.unknown();
/** A Claw run callback's answer once the run's fate is recorded. */
const callbackResponse = z.object({ success: z.literal(true), persisted: z.boolean() });

/**
 * `/internal`: routes for other Xyne services (Claw, claw-auth, the transit proxy, the
 * encryption service), never the dashboard. Each part has its own login (the API's auth map).
 * Key order is the mount order.
 */
export const internal = route('/internal', {
  sdlc,
  canvas,
  transitProxy,
  /** Posts a message as the human user `userId` (claw-auth's twin approvals): the bot route's body plus `userId`. */
  postAsUser: {
    method: 'POST',
    path: '/postAsUser',
    body,
    response: appsChatActionResponseSchema,
  },
  /** Adds the reaction `emojiName` to `messageId` as the user `userId`. */
  reactAsUser: {
    method: 'POST',
    path: '/reactAsUser',
    body,
    response: z.object({ success: z.literal(true), reactions: z.unknown() }),
  },
  /**
   * TEMPORARY (XYNE-67075): one value's facts for the encryption service, `{ text, extractors }`.
   * Kept until every encryption deployment calls extract-batch.
   */
  contentExtract: {
    method: 'POST',
    path: '/content/extract',
    body,
    response: z.record(z.string(), z.unknown()),
  },
  /** TEMPORARY (XYNE-67075): `{ items: [{ text, extractors }] }` → the facts per item, in order. */
  contentExtractBatch: {
    method: 'POST',
    path: '/content/extract-batch',
    body,
    response: z.object({ results: z.array(z.record(z.string(), z.unknown())) }),
  },
  /** TEMPORARY (XYNE-67075): `{ items: [{ template, inputs }] }` → the built value per item, in order. */
  contentComposeBatch: {
    method: 'POST',
    path: '/content/compose-batch',
    body,
    response: z.object({ results: z.array(z.string()) }),
  },
  /**
   * The encryption service's check before it deletes registered transit keys: which of these
   * workspace logins (`auth_session_workspace_access` ids, the JWT `wsa`) and auth sessions
   * (the JWT `sid`) are gone or expired. Only the ids answered may lose their key; the rest are
   * live logins. `x-s2s-key` must be ENC_S2S_KEY (the controller's check).
   */
  deadTransitKeyOwners: {
    method: 'POST',
    path: '/transit-key-owners/dead',
    body: z.object({
      workspaceAccessIds: z.array(z.string().min(1)).max(1000).optional(),
      // Legacy (token without wsa): remove once every access token carries it.
      sessionIds: z.array(z.string().min(1)).max(1000).optional(),
    }),
    response: z.object({ workspaceAccessIds: z.array(z.string()), sessionIds: z.array(z.string()) }),
  },
  /** The DM channel between `userId` and `targetUserId` in `workspaceId`, created when missing. */
  getOrCreateDm: {
    method: 'POST',
    path: '/getOrCreateDm',
    body,
    response: z.object({ channelId: z.string() }),
  },
  /** Stores a twin reply draft for the user to review. */
  twinReplyDraft: {
    method: 'POST',
    path: '/twin-reply-draft',
    body,
    response: z.object({ ok: z.literal(true) }),
  },
  /** Whether `conversationId` exists and `userId` may access it (Claw, before binding a session). */
  conversationAccess: {
    method: 'POST',
    path: '/conversation-access',
    body,
    response: z.object({ exists: z.boolean(), canAccess: z.boolean() }),
  },
  /** Claw's result for an email auto-draft run. */
  autodraftCallback: {
    method: 'POST',
    path: '/email/autodraft-callback/:conversationId/:channelId',
    params: z.object({ conversationId: z.string(), channelId: z.string() }),
    body,
    response: callbackResponse,
  },
  /** Claw's result for a desk report run. */
  deskReportCallback: {
    method: 'POST',
    path: '/desk-report/callback/:channelId/:attachmentId',
    params: z.object({ channelId: z.string(), attachmentId: z.string() }),
    body,
    response: callbackResponse,
  },
  /** Claw's result for a desk thread canvas run. */
  deskCanvasCallback: {
    method: 'POST',
    path: '/desk-canvas/callback/:canvasId',
    params: z.object({ canvasId: z.string() }),
    body,
    response: callbackResponse,
  },
});
