import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { encryptedTexts, unreadableString } from '../../../core/unreadable-string.js';
import { sdlc } from './sdlc/index.js';
import { transitProxy } from './transit-proxy/index.js';

// ─── The S2S routes app.ts wrote inline (the twin reply draft, the ─────────────────────────
// ─── Claw run callbacks): claw-auth calls them with its service assertion, checked by the ───────
// ─── controllers. Bodies are open here: the controllers check them as app.ts did, ───────────────
// ─── with the same answers. Their plaintext bodies are never logged. ────────────────────────────

const body = z.unknown();
/**
 * A finished Claw run's result, encrypted by Claw's data plane on its lane (login `claw-result`).
 * `resultJson` stands in for `result` when the step asked for JSON: each text in it is encrypted on
 * its own; its keys, numbers and booleans are readable.
 */
const clawRunResult = z.object({
  sessionId: z.string().optional(),
  status: z.string().optional(),
  result: unreadableString().optional(),
  resultJson: encryptedTexts(z.record(z.string(), z.unknown())).optional(),
  error: unreadableString().optional(),
  toolsUsed: z.array(z.string()).optional(),
  /** Files of the answer that were not sent. */
  filesNotSent: z.number().optional(),
});
/** A Claw run callback's answer once the run's fate is recorded. */
const callbackResponse = z.object({ success: z.literal(true), persisted: z.boolean() });

/**
 * `/internal`: routes for other Xyne services (Claw, claw-auth, the transit proxy, the
 * encryption service), never the dashboard. Each part has its own login (the API's auth map).
 * Key order is the mount order.
 */
export const internal = route('/internal', {
  sdlc,
  transitProxy,
  /**
   * The encryption service's check before it uses or deletes registered transit keys: which of these
   * workspace logins (`auth_session_workspace_access` ids, the JWT `wsa`) are gone or expired. Only the
   * ids answered may lose their key; the rest are live logins. With `workspaceId`, an id whose row is of
   * another workspace is never answered. Only the encryption service's signed
   * service assertion for this body is accepted (the controller's check).
   */
  deadTransitKeyOwners: {
    method: 'POST',
    path: '/transit-key-owners/dead',
    body: z.object({
      workspaceAccessIds: z.array(z.string().min(1)).max(1000),
      workspaceId: z.string().min(1).optional(),
    }),
    response: z.object({ workspaceAccessIds: z.array(z.string()) }),
  },
  /**
   * Whether `workspaceAccessId` (an `auth_session_workspace_access` id, the JWT `wsa`) is a live
   * login of `workspaceId`. Only the encryption service's signed service assertion for this body is
   * accepted (the controller's check).
   */
  transitKeyOwnerInWorkspace: {
    method: 'POST',
    path: '/transit-key-owners/in-workspace',
    body: z.object({ workspaceAccessId: z.string().min(1), workspaceId: z.string().min(1) }),
    response: z.object({ active: z.boolean() }),
  },
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /** Stores a twin reply draft for the user to review. */
  // twinReplyDraft: {
  //   method: 'POST',
  //   path: '/twin-reply-draft',
  //   body,
  //   response: z.object({ ok: z.literal(true) }),
  // },
  /**
   * A canvas's CanvasContentKey for claw-auth, as a grant sealed to claw-auth's own key (role `claw-auth`
   * in the encryption service's service_keys): the backend asks the encryption service and relays the
   * grant, which it can't open. claw-auth never calls the encryption service itself. 404
   * `CANVAS_KEY_NOT_FOUND`: the canvas has no key.
   */
  clawCanvasKey: {
    method: 'POST',
    path: '/claw-canvas-key',
    body: z.object({ workspaceId: z.string().min(1), canvasId: z.string().min(1) }),
    response: z.object({ grant: z.string(), keyVersion: z.number() }),
  },
  /** Whether `conversationId` exists and `userId` may access it (Claw, before binding a session). */
  conversationAccess: {
    method: 'POST',
    path: '/conversation-access',
    body,
    response: z.object({ exists: z.boolean(), canAccess: z.boolean() }),
  },
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /**
  //  * Claw's result for an email auto-draft run. `runId` is the run Spaces dispatched for this
  //  * conversation and channel; `persisted` is false when no such run is waiting.
  //  */
  // autodraftCallback: {
  //   method: 'POST',
  //   path: '/email/autodraft-callback/:conversationId/:channelId',
  //   params: z.object({ conversationId: z.string(), channelId: z.string() }),
  //   query: z.object({ runId: z.string().optional() }),
  //   body,
  //   response: callbackResponse,
  // },
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /** Claw's result for a desk report run. */
  // deskReportCallback: {
  //   method: 'POST',
  //   path: '/desk-report/callback/:channelId/:attachmentId',
  //   params: z.object({ channelId: z.string(), attachmentId: z.string() }),
  //   body,
  //   response: callbackResponse,
  // },
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /** Claw's result for a desk thread canvas run. `runId` is the run Spaces dispatched for this canvas. */
  // deskCanvasCallback: {
  //   method: 'POST',
  //   path: '/desk-canvas/callback/:canvasId',
  //   params: z.object({ canvasId: z.string() }),
  //   query: z.object({ runId: z.string().optional() }),
  //   body,
  //   response: callbackResponse,
  // },
  /**
   * Claw's result for an automation's parked RUN_AGENT step: `resultJson` always, an answer that is
   * plain text as `{ result: text }`.
   */
  automationClawCallback: {
    method: 'POST',
    path: '/automations/claw-callback/:executionId/:stepName',
    params: z.object({ executionId: z.string(), stepName: z.string() }),
    query: z.object({ runId: z.string().optional(), workspaceId: z.string().optional() }),
    body: clawRunResult,
    // Nothing is derived from the texts.
    sourceToDerived: { result: {}, error: {} },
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
      runId: z.string().optional(),
      nodePath: z.unknown().optional(),
      attempt: z.unknown().optional(),
      turn: z.unknown().optional(),
      // Read by claw-auth: the step asked for a JSON answer.
      output: z.string().optional(),
      workspaceId: z.string().optional(),
      userId: z.string().optional(),
    }),
    body: clawRunResult,
    // Nothing is derived from the texts.
    sourceToDerived: { result: {}, error: {} },
    response: z.object({ success: z.literal(true), ignored: z.string().optional() }),
  },
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /** Claw's terminal result for a call AI run (CALL_AI_USE_CLAW_AGENT); `persisted` is false when nothing waits for it. */
  // callAiClawCallback: {
  //   method: 'POST',
  //   path: '/call-ai/claw-callback/:runKey',
  //   params: z.object({ runKey: z.string() }),
  //   body,
  //   response: callbackResponse,
  // },
  /**
   * A person's brain build run ended, however it ended (xyne-claw-auth, when the run's result comes
   * back or its recovery gives up). The backend stops the batch the run left unfinished, so the
   * brain card shows Continue at once. Claw-only: claw-auth's service assertion. 404 when the person isn't in
   * the workspace.
   */
  brainBuildEnded: {
    method: 'POST',
    path: '/claw/brain-build-ended',
    body: z.object({
      userId: z.string().trim().min(1).max(128),
      workspaceId: z.string().trim().min(1).max(128),
      /** When the run that ended started (ms): only a batch it claimed is stopped. */
      runStartedAt: z.number().int().positive().optional(),
      /** The person pressed Stop: the items left unfinished don't lose a try. */
      stoppedByPerson: z.boolean().optional(),
    }),
    response: z.object({ success: z.literal(true), stopped: z.boolean(), waiting: z.number(), lastBatchFailed: z.boolean() }),
  },
  /**
   * The person clicked Try again on their brain card: the sources given up on (3 failed tries) wait for
   * the next Build all again. claw-auth checks that the clicker is the brain's owner; the backend, that this
   * person is in this workspace (404 otherwise).
   */
  brainRetryGivenUp: {
    method: 'POST',
    path: '/claw/brain-retry-given-up',
    body: z.object({
      userId: z.string().trim().min(1).max(128),
      workspaceId: z.string().trim().min(1).max(128),
    }),
    response: z.object({ success: z.literal(true), retried: z.number() }),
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
