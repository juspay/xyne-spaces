import { api } from '@xyne/spec';
import { handleClawCallAiCallback } from '@/controllers/clawCallAiCallback.handler';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { coerceTwinReplyDraft } from '@/services/twinReplyDraftService';
import { logger } from '@/utils/logger';
import { handleWorkflowClawCallback } from '@/workflowsV2/agents/callback';
import { clawService } from './clawService';
import {
  checkConversationAccessForNamedUser,
  getOrCreateDmInNamedWorkspace,
  handleAutoDraftClawCallbackInChannelWorkspace,
  handleAutomationClawCallbackInExecutionWorkspace,
  handleDeskCanvasClawCallbackInCanvasWorkspace,
  handleDeskReportClawCallbackInChannelWorkspace,
  postAsNamedUser,
  reactAsNamedUser,
  readClawUserProfileForNamedUser,
  storeTwinReplyDraftInOwnerWorkspace,
} from '@/bypassAcl/apiRouteServices';
import { endBuildRunInWorkspace, retryGivenUpInWorkspace } from '@/bypassAcl/brainServices';

// ─── The S2S routes app.ts wrote inline (/internal/postAsUser, the ────────────────────────────
// ─── Claw run callbacks), with the same answers. claw-auth alone calls them, and signs each call. ─
// ─── The bodies can carry message plaintext: never log them. ────────────────────────────────────

const clawOptions = { checks: { clawService } };

/** POST /internal/postAsUser: a USER message posted for the human `userId` (never a BOT one). 201. */
export const internalPostAsUser = controller(api.internal.postAsUser, clawOptions, async ({ body }, reply) => {
  const result = await postAsNamedUser((body as { userId?: string } | undefined)?.userId, body);
  reply.status(201);
  return result;
});

/** POST /internal/reactAsUser: adds `emojiName` to `messageId` as `userId`. */
export const internalReactAsUser = controller(api.internal.reactAsUser, clawOptions, async ({ body }) => {
  try {
    const { messageId, emojiName, userId } = (body ?? {}) as {
      messageId?: string;
      emojiName?: string;
      userId?: string;
    };

    if (!messageId || !emojiName || !userId) {
      throw new ContractError(400, { error: 'messageId, emojiName and userId are required' });
    }
    const emoji = emojiName.trim();
    if (!emoji || emoji.length > 100) {
      throw new ContractError(400, { error: 'Invalid emoji name' });
    }

    const reactions = await reactAsNamedUser(userId, messageId, emoji);
    logger.info(`[reactAsUser] ${emoji} as user ${userId} on message ${messageId}`);
    return { success: true as const, reactions };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in reactAsUser:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /internal/getOrCreateDm: the DM channel between `userId` and `targetUserId`. */
export const internalGetOrCreateDm = controller(api.internal.getOrCreateDm, clawOptions, async ({ body }) => {
  try {
    const { userId, targetUserId, workspaceId } = (body ?? {}) as {
      userId?: string; targetUserId?: string; workspaceId?: string;
    };
    if (!userId || !targetUserId || !workspaceId) {
      throw new ContractError(400, { error: 'userId, targetUserId and workspaceId are required' });
    }
    const channelId = await getOrCreateDmInNamedWorkspace(userId, targetUserId, workspaceId);
    return { channelId };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[getOrCreateDm] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/** POST /internal/twin-reply-draft: stores a twin reply draft, with its destination's name. */
export const internalTwinReplyDraft = controller(api.internal.twinReplyDraft, clawOptions, async ({ body }) => {
  try {
    const parsed = coerceTwinReplyDraft(body);
    if ('error' in parsed) {
      throw new ContractError(400, { error: parsed.error });
    }
    const { draft } = parsed;
    // As the draft's owner, in the draft's workspace (both named in it).
    await storeTwinReplyDraftInOwnerWorkspace(draft);
    return { ok: true as const };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[twin-reply-draft] create failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/**
 * POST /internal/conversation-access: the conversation-access check for claw. Claw sessions are
 * keyed by conversationId (not userId), so claw must verify the caller may access a conversation
 * before binding its session. Answers whether the conversation exists and whether the user is a
 * member of its channel (or it is a PUBLIC channel in the user's workspace). Spaces owns this ACL.
 */
export const internalConversationAccess = controller(api.internal.conversationAccess, clawOptions, async ({ body }) => {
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

/** POST /internal/email/autodraft-callback/:conversationId/:channelId?runId=: Claw's auto-draft result. */
export const internalAutodraftCallback = controller(api.internal.autodraftCallback, clawOptions, async ({ params, query, body }) =>
  handleAutoDraftClawCallbackInChannelWorkspace({ ...params, runId: query.runId }, body),
);

/** POST /internal/desk-report/callback/:channelId/:attachmentId: Claw's desk report result. */
export const internalDeskReportCallback = controller(api.internal.deskReportCallback, clawOptions, async ({ params, body }) =>
  handleDeskReportClawCallbackInChannelWorkspace(params, body),
);

/** POST /internal/desk-canvas/callback/:canvasId: Claw's desk thread canvas result. */
export const internalDeskCanvasCallback = controller(api.internal.deskCanvasCallback, clawOptions, async ({ params, body }) =>
  handleDeskCanvasClawCallbackInCanvasWorkspace(params, body),
);

/** POST /internal/automations/claw-callback/:executionId/:stepName: Claw's result for an automation's parked agent step. */
export const internalAutomationClawCallback = controller(api.internal.automationClawCallback, clawOptions, async ({ params, body }) =>
  handleAutomationClawCallbackInExecutionWorkspace(params, body),
);

/** POST /internal/workflows-v2/claw-callback/:executionId?nodePath=&attempt=&turn=: Claw's result for a workflow's parked agent step. */
export const internalWorkflowClawCallback = controller(api.internal.workflowClawCallback, clawOptions, async ({ params, query, body }) =>
  handleWorkflowClawCallback(params, query, body),
);

/** POST /internal/call-ai/claw-callback/:runKey: Claw's terminal result for a call AI run. */
export const internalCallAiClawCallback = controller(api.internal.callAiClawCallback, clawOptions, async ({ params, body }) =>
  handleClawCallAiCallback(params, body),
);

/**
 * POST /internal/claw/brain-build-ended { userId, workspaceId }: the person's brain build run ended.
 * The batch it left unfinished is stopped now (services/brain/brainWrites.ts endBuildRun).
 */
export const internalBrainBuildEnded = controller(api.internal.brainBuildEnded, clawOptions, async ({ body }) => {
  if (!config.vespa.brainIngestEnabled) throw new ContractError(404, { error: 'Not found' });
  const ended = await endBuildRunInWorkspace(body.userId, body.workspaceId, body.runStartedAt, body.stoppedByPerson);
  if (!ended) throw new ContractError(404, { error: 'User not found in this workspace' });
  return { success: true as const, ...ended };
});

/** POST /internal/claw/brain-retry-given-up { userId, workspaceId }: the sources given up on wait for the next Build all again. */
export const internalBrainRetryGivenUp = controller(api.internal.brainRetryGivenUp, clawOptions, async ({ body }) => {
  if (!config.vespa.brainIngestEnabled) throw new ContractError(404, { error: 'Not found' });
  const retried = await retryGivenUpInWorkspace(body.userId, body.workspaceId);
  if (retried === null) throw new ContractError(404, { error: 'User not found in this workspace' });
  return { success: true as const, retried };
});

/** POST /internal/claw/user-profile { userId }: the Spaces profile claw-auth creates its own user row from. */
export const internalClawUserProfile = controller(api.internal.clawUserProfile, clawOptions, async ({ body }) => {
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
