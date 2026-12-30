import { api } from '@xyne/spec';
// import { handleClawCallAiCallback } from '@/controllers/clawCallAiCallback.handler'; (disabled callback)
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { getEncryptionProvider } from '@/services/encryption';
// import { coerceTwinReplyDraft } from '@/services/twinReplyDraftService'; (disabled callback)
import { logger } from '@/utils/logger';
// import { handleWorkflowClawCallback } from '@/workflowsV2/agents/callback'; (disabled callback)
import { clawForUser, clawSignedBody } from './clawService';
import {
  canNamedUserViewCanvas,
  checkConversationAccessForNamedUser,
  // The disabled callbacks' (fa30d7-10): handleAutoDraftClawCallbackInChannelWorkspace, handleAutomationClawCallbackInExecutionWorkspace,
  // handleDeskCanvasClawCallbackInCanvasWorkspace, handleDeskReportClawCallbackInChannelWorkspace, storeTwinReplyDraftInOwnerWorkspace.
  readClawUserProfileForNamedUser,
} from '@/bypassAcl/apiRouteServices';
import { endBuildRunInWorkspace, retryGivenUpInWorkspace } from '@/bypassAcl/brainServices';

// ─── The S2S routes app.ts wrote inline (the twin reply draft, the ─────────────────────────
// ─── Claw run callbacks), with the same answers. claw-auth alone calls them, and signs each call. ─
// ─── The bodies can carry message plaintext: never log them. ────────────────────────────────────

// The disabled callbacks' (fa30d7-10): const clawOptions = { checks: { clawService } };

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/twin-reply-draft: stores a twin reply draft, with its destination's name. */
// export const internalTwinReplyDraft = controller(api.internal.twinReplyDraft, clawOptions, async ({ body }) => {
//   try {
//     const parsed = coerceTwinReplyDraft(body);
//     if ('error' in parsed) {
//       throw new ContractError(400, { error: parsed.error });
//     }
//     const { draft } = parsed;
//     // As the draft's owner, in the draft's workspace (both named in it).
//     await storeTwinReplyDraftInOwnerWorkspace(draft);
//     return { ok: true as const };
//   } catch (err) {
//     if (err instanceof ContractError) throw err;
//     logger.error('[twin-reply-draft] create failed', err);
//     throw new ContractError(500, { error: 'Internal error' });
//   }
// });

/**
 * POST /internal/claw-canvas-key: a canvas's key for claw-auth. The backend asks the encryption service (its own
 * signed call) for a grant sealed to claw-auth's pinned key and relays it: the backend can't open it, and claw-auth
 * never reaches the encryption service. For the person the Claw user token names, in its workspace: 403 when they
 * can't open the canvas.
 */
export const internalClawCanvasKey = controller(api.internal.clawCanvasKey, clawForUser, async ({ body, access }) => {
  const { sub: userId, workspaceId } = access.clawUser;
  if (!(await canNamedUserViewCanvas(body.canvasId, userId, workspaceId))) throw new ContractError(403, { error: 'Permission denied' });
  const grant = await getEncryptionProvider().grantCanvasKey({ workspaceId, canvasId: body.canvasId, role: 'claw-auth' });
  if (!grant) throw new ContractError(404, { error: 'Canvas has no key', code: 'CANVAS_KEY_NOT_FOUND' });
  return { grant: grant.grant, keyVersion: grant.keyVersion };
});

/**
 * POST /internal/conversation-access: the conversation-access check for claw. Claw sessions are
 * keyed by conversationId (not userId), so claw must verify the caller may access a conversation
 * before binding its session. Answers whether the conversation exists and whether the user is a
 * member of its channel (or it is a PUBLIC channel in the user's workspace). Spaces owns this ACL.
 */
export const internalConversationAccess = controller(api.internal.conversationAccess, clawSignedBody, async ({ body }) => {
  try {
    const { conversationId, userId } = (body ?? {}) as { conversationId?: string; userId?: string };
    if (!conversationId || !userId) {
      throw new ContractError(400, { error: 'conversationId and userId are required' });
    }
    return await checkConversationAccessForNamedUser(conversationId, userId);
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[conversation-access] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/email/autodraft-callback/:conversationId/:channelId?runId=: Claw's auto-draft result. */
// export const internalAutodraftCallback = controller(api.internal.autodraftCallback, clawOptions, async ({ params, query, body }) =>
//   handleAutoDraftClawCallbackInChannelWorkspace({ ...params, runId: query.runId }, body),
// );

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/desk-report/callback/:channelId/:attachmentId: Claw's desk report result. */
// export const internalDeskReportCallback = controller(api.internal.deskReportCallback, clawOptions, async ({ params, body }) =>
//   handleDeskReportClawCallbackInChannelWorkspace(params, body),
// );

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/desk-canvas/callback/:canvasId?runId=: Claw's desk thread canvas result. */
// export const internalDeskCanvasCallback = controller(api.internal.deskCanvasCallback, clawOptions, async ({ params, query, body }) =>
//   handleDeskCanvasClawCallbackInCanvasWorkspace({ ...params, runId: query.runId }, body),
// );

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/automations/claw-callback/:executionId/:stepName?runId=: Claw's result for an automation's parked agent step. */
// export const internalAutomationClawCallback = controller(api.internal.automationClawCallback, clawOptions, async ({ params, query, body }) =>
//   handleAutomationClawCallbackInExecutionWorkspace({ ...params, runId: query.runId }, body),
// );

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/workflows-v2/claw-callback/:executionId?runId=&nodePath=&attempt=&turn=: Claw's result for a workflow's parked agent step. */
// export const internalWorkflowClawCallback = controller(api.internal.workflowClawCallback, clawOptions, async ({ params, query, body }) =>
//   handleWorkflowClawCallback(params, query, body),
// );

// DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// /** POST /internal/call-ai/claw-callback/:runKey: Claw's terminal result for a call AI run. */
// export const internalCallAiClawCallback = controller(api.internal.callAiClawCallback, clawOptions, async ({ params, body }) =>
//   handleClawCallAiCallback(params, body),
// );

/**
 * POST /internal/claw/brain-build-ended { userId, workspaceId }: the person's brain build run ended.
 * The batch it left unfinished is stopped now (services/brain/brainWrites.ts endBuildRun).
 */
export const internalBrainBuildEnded = controller(api.internal.brainBuildEnded, clawSignedBody, async ({ body }) => {
  if (!config.vespa.brainIngestEnabled) throw new ContractError(404, { error: 'Not found' });
  const ended = await endBuildRunInWorkspace(body.userId, body.workspaceId, body.runStartedAt, body.stoppedByPerson);
  if (!ended) throw new ContractError(404, { error: 'User not found in this workspace' });
  return { success: true as const, ...ended };
});

/** POST /internal/claw/brain-retry-given-up: the sources the clicking person (their Claw user token) gave up on wait for the next Build all again. */
export const internalBrainRetryGivenUp = controller(api.internal.brainRetryGivenUp, clawForUser, async ({ access }) => {
  if (!config.vespa.brainIngestEnabled) throw new ContractError(404, { error: 'Not found' });
  const retried = await retryGivenUpInWorkspace(access.clawUser.sub, access.clawUser.workspaceId);
  if (retried === null) throw new ContractError(404, { error: 'User not found in this workspace' });
  return { success: true as const, retried };
});

/** POST /internal/claw/user-profile { userId }: the Spaces profile claw-auth creates its own user row from. */
export const internalClawUserProfile = controller(api.internal.clawUserProfile, clawSignedBody, async ({ body }) => {
  try {
    const { userId } = (body ?? {}) as { userId?: unknown };
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new ContractError(400, { error: 'userId is required' });
    }
    const user = await readClawUserProfileForNamedUser(userId.trim());
    if (!user) {
      throw new ContractError(404, { error: 'User not found' });
    }
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      spacesOrgMemberId: user.orgMemberId || null,
      workspaceId: user.workspaceId || null,
      spacesOrgId: user.workspace?.orgId ?? null,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[claw-internal] user-profile failed', error);
    throw new ContractError(500, { error: 'Internal error' });
  }
});
