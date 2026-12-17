import { route } from '../../../core/api-route.js';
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
  /**
   * The encryption service's access check before it prepares a request with an outbound
   * credential (seal-event target `credential`): may `resource` use the credential? Decided by the
   * backend's rule for `accessRule`, checked against `accessRef`; both come from the credential's
   * row in the encryption service, never from a caller. `{ allowed: true }` only then.
   * `x-s2s-key` must be ENC_S2S_KEY (the controller's check).
   */
  outboundVerify: {
    method: 'POST',
    path: '/outbound/verify',
    body: z.object({
      /** The backend's rule that decides, from the credential's row. */
      accessRule: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
      /** What the rule checks against, from the credential's row. */
      accessRef: z.string().min(1).max(128),
      credentialId: z.string().min(1),
      name: z.string().min(1),
      orgId: z.string().min(1),
      workspaceId: z.string().min(1),
      /** The caller's Istio identity, as the encryption service read it. */
      caller: z.string().min(1),
      purpose: z.string().min(1),
      method: z.string().min(1),
      path: z.string().min(1),
      /** What the request is made for, as the caller named it (shape checked by the encryption service). */
      resource: z.object({
        type: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
        id: z.string().min(1).max(128),
        part: z.string().min(1).max(128).optional(),
      }),
    }),
    response: z.object({ allowed: z.boolean() }),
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
  /** Claw's result for an automation's parked RUN_AGENT step: stored on the step, and the run resumed. */
  automationClawCallback: {
    method: 'POST',
    path: '/automations/claw-callback/:executionId/:stepName',
    params: z.object({ executionId: z.string(), stepName: z.string() }),
    body,
    response: z.object({ success: z.literal(true) }),
  },
  /**
   * Claw's completion callback for a workflow's parked RUN_AGENT step. `nodePath` and `attempt`
   * (required, checked by the controller) say which gate it answers and whether that gate is
   * still current; `turn`, which turn of the step's conversation. `ignored`: why nothing resumed.
   */
  workflowClawCallback: {
    method: 'POST',
    path: '/workflows-v2/claw-callback/:executionId',
    params: z.object({ executionId: z.string() }),
    query: z.object({
      nodePath: z.unknown().optional(),
      attempt: z.unknown().optional(),
      turn: z.unknown().optional(),
      // The run's workspace and creator, so the run is read as that user. Absent on older callbacks.
      workspaceId: z.string().optional(),
      userId: z.string().optional(),
    }),
    body,
    response: z.object({ success: z.literal(true), ignored: z.string().optional() }),
  },
  /** Claw's terminal result for a call AI run (CALL_AI_USE_CLAW_AGENT); `persisted` is false when nothing waits for it. */
  callAiClawCallback: {
    method: 'POST',
    path: '/call-ai/claw-callback/:runKey',
    params: z.object({ runKey: z.string() }),
    body,
    response: callbackResponse,
  },
  /**
   * The Spaces profile xyne-claw-auth creates its own user row from, the first time that user
   * reaches it (claw-auth has no access to the Spaces DB). Body `{ userId }`, checked by the
   * controller. Claw-only: `x-s2s-key` must be XYNE_CLAW_S2S_KEY.
   */
  clawUserProfile: {
    method: 'POST',
    path: '/claw/user-profile',
    body,
    response: z.object({
      id: z.string(),
      email: z.string(),
      name: z.string(),
      spacesOrgMemberId: z.string().nullable(),
      workspaceId: z.string().nullable(),
      spacesOrgId: z.string().nullable(),
    }),
  },
});
