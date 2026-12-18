import { api } from '@xyne/spec';
import { ChatController } from '@/apps/controllers/chatController';
import { unifiedDMService } from '@/bots/unified/services/unified-dm-service';
import { handleClawCallback } from '@/automations/routes/claw-callback.handler';
import { handleAutoDraftCallback } from '@/controllers/autodraftCallback.handler';
import { handleClawCallAiCallback } from '@/controllers/clawCallAiCallback.handler';
import { handleDeskReportCallback } from '@/controllers/deskReportCallback.handler';
import { handleDeskThreadCanvasCallback } from '@/controllers/deskThreadCanvasCallback.handler';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { addReactionAsUser } from '@/services/reactionService';
import { coerceTwinReplyDraft, createTwinReplyDraft, destinationNameLookup } from '@/services/twinReplyDraftService';
import { logger } from '@/utils/logger';
import { handleWorkflowClawCallback } from '@/workflowsV2/agents/callback';
import { s2sKey } from './sdlc.controller';
import { clawService } from './clawService';
import { asService, inWorkspace } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

// ─── The S2S routes app.ts wrote inline (/internal/postAsUser, the ────────────────────────────
// ─── Claw run callbacks), with the same key check (INTERNAL_S2S_KEY) and ──
// ─── the same answers. The bodies can carry message plaintext: never log them. ──────────────────

const options = { checks: { s2sKey } };

const clawOptions = { checks: { clawService } };

/**
 * Runs `fn` in the user's own workspace, as that user: these service routes act for the user they
 * name. A user that is gone runs unscoped, so its lookups fail and the route answers as before.
 */
async function asNamedUser<T>(userId: string | undefined, reason: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = userId
    ? await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'user', { id: userId }).catch(() => null)
    : null;
  if (!userId || !workspaceId) return fn();
  return inWorkspace(['User', 'Channel', 'ChannelParticipant', 'Conversation', 'Message'], reason, { userId, workspaceId }, fn);
}

/** Runs `fn` in the workspace of the row a claw callback names; a row that is gone runs unscoped. */
async function inRowWorkspace<T>(model: string, where: Record<string, unknown>, reason: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), model, where).catch(() => null);
  if (!workspaceId) return fn();
  return asService(['Channel', 'Conversation', 'Canvas', 'WorkflowExecution', 'Message'], reason, 'claw-callback', workspaceId, fn);
}

/** POST /internal/postAsUser: a USER message posted for the human `userId` (never a BOT one). 201. */
export const internalPostAsUser = controller(api.internal.postAsUser, options, async ({ body }, reply) => {
  const result = await asNamedUser(
    (body as { userId?: string } | undefined)?.userId,
    'internal postAsUser: post as the named user, in their workspace',
    async () => await new ChatController().postAsUser(body),
  );
  reply.status(201);
  return result;
});

/** POST /internal/reactAsUser: adds `emojiName` to `messageId` as `userId`. */
export const internalReactAsUser = controller(api.internal.reactAsUser, options, async ({ body }) => {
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

    const reactions = await asNamedUser(userId, 'internal reactAsUser: react as the named user, in their workspace', async () =>
      await addReactionAsUser(messageId, userId, emoji));
    logger.info(`[reactAsUser] ${emoji} as user ${userId} on message ${messageId}`);
    return { success: true as const, reactions };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error in reactAsUser:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /internal/getOrCreateDm: the DM channel between `userId` and `targetUserId`. */
export const internalGetOrCreateDm = controller(api.internal.getOrCreateDm, options, async ({ body }) => {
  try {
    const { userId, targetUserId, workspaceId } = (body ?? {}) as {
      userId?: string; targetUserId?: string; workspaceId?: string;
    };
    if (!userId || !targetUserId || !workspaceId) {
      throw new ContractError(400, { error: 'userId, targetUserId and workspaceId are required' });
    }
    const channelId = await inWorkspace(
      ['Channel', 'ChannelParticipant', 'User'],
      'internal getOrCreateDm: the DM between two users of the named workspace, as the first',
      { userId, workspaceId },
      async () => await unifiedDMService.getOrCreateDirectMessage(userId, targetUserId, workspaceId),
    );
    return { channelId };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[getOrCreateDm] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/** POST /internal/twin-reply-draft: stores a twin reply draft, with its destination's name. */
export const internalTwinReplyDraft = controller(api.internal.twinReplyDraft, options, async ({ body }) => {
  try {
    const parsed = coerceTwinReplyDraft(body);
    if ('error' in parsed) {
      throw new ContractError(400, { error: parsed.error });
    }
    const { draft } = parsed;
    // As the draft's owner, in the draft's workspace (both named in it).
    await inWorkspace(
      ['DraftMessage', 'Channel', 'User'],
      "internal twin reply draft: store a draft for its owner, in the draft's workspace",
      { userId: draft.ownerUserId, workspaceId: draft.workspaceId },
      async () => {
    const lookup = destinationNameLookup(draft);
    if (lookup) {
      try {
        const prisma = DatabaseClient.getInstance();
        if (lookup.field === 'destinationChannelName') {
          const chan = await prisma.channel.findUnique({ where: { id: lookup.id }, select: { name: true } });
          if (chan?.name) parsed.draft.destinationChannelName = chan.name;
        } else {
          const target = await prisma.user.findUnique({ where: { id: lookup.id }, select: { name: true, displayName: true } });
          const name = target?.displayName || target?.name;
          if (name) parsed.draft.destinationUserName = name;
        }
      } catch (err) {
        logger.warn('[twin-reply-draft] destination name resolution failed', err);
      }
    }
    await createTwinReplyDraft(draft);
      },
    );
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
export const internalConversationAccess = controller(api.internal.conversationAccess, options, async ({ body }) => {
  try {
    const { conversationId, userId } = (body ?? {}) as { conversationId?: string; userId?: string };
    if (!conversationId || !userId) {
      throw new ContractError(400, { error: 'conversationId and userId are required' });
    }
    return await asNamedUser(userId, "internal conversation access: check the named user's access, in their workspace", async () => {
    const prisma = DatabaseClient.getInstance();
    const conv = await prisma.conversation.findUnique({
      where: { conversationId },
      select: { channelId: true },
    });
    if (!conv) {
      return { exists: false, canAccess: false };
    }
    const participant = await prisma.channelParticipant.findUnique({
      where: { channelId_userId: { channelId: conv.channelId, userId } },
      select: { id: true },
    });
    let canAccess = participant !== null;
    if (!canAccess) {
      const channel = await prisma.channel.findUnique({
        where: { id: conv.channelId },
        select: { visibility: true, workspaceId: true },
      });
      if (channel?.visibility === 'PUBLIC') {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
        canAccess = !!user?.workspaceId && user.workspaceId === channel.workspaceId;
      }
    }
    return { exists: true, canAccess };
    });
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[conversation-access] failed', err);
    throw new ContractError(500, { error: 'Internal error' });
  }
});

/** POST /internal/email/autodraft-callback/:conversationId/:channelId: Claw's auto-draft result. */
export const internalAutodraftCallback = controller(api.internal.autodraftCallback, clawOptions, async ({ params, body }) =>
  inRowWorkspace('channel', { id: params.channelId }, "claw auto-draft callback: in the channel's workspace", async () =>
    await handleAutoDraftCallback(params, body)),
);

/** POST /internal/desk-report/callback/:channelId/:attachmentId: Claw's desk report result. */
export const internalDeskReportCallback = controller(api.internal.deskReportCallback, clawOptions, async ({ params, body }) =>
  inRowWorkspace('channel', { id: params.channelId }, "claw desk report callback: in the channel's workspace", async () =>
    await handleDeskReportCallback(params, body)),
);

/** POST /internal/desk-canvas/callback/:canvasId: Claw's desk thread canvas result. */
export const internalDeskCanvasCallback = controller(api.internal.deskCanvasCallback, clawOptions, async ({ params, body }) =>
  inRowWorkspace('canvas', { id: params.canvasId }, "claw desk canvas callback: in the canvas's workspace", async () =>
    await handleDeskThreadCanvasCallback(params, body)),
);

/** POST /internal/automations/claw-callback/:executionId/:stepName: Claw's result for an automation's parked agent step. */
export const internalAutomationClawCallback = controller(api.internal.automationClawCallback, clawOptions, async ({ params, body }) =>
  inRowWorkspace('workflowExecution', { id: params.executionId }, "claw automation callback: in the execution's workspace", async () =>
    await handleClawCallback(params, body)),
);

/** POST /internal/workflows-v2/claw-callback/:executionId?nodePath=&attempt=&turn=: Claw's result for a workflow's parked agent step. */
export const internalWorkflowClawCallback = controller(api.internal.workflowClawCallback, clawOptions, async ({ params, query, body }) =>
  handleWorkflowClawCallback(params, query, body),
);

/** POST /internal/call-ai/claw-callback/:runKey: Claw's terminal result for a call AI run. */
export const internalCallAiClawCallback = controller(api.internal.callAiClawCallback, clawOptions, async ({ params, body }) =>
  handleClawCallAiCallback(params, body),
);

/** POST /internal/claw/user-profile { userId }: the Spaces profile claw-auth creates its own user row from. */
export const internalClawUserProfile = controller(api.internal.clawUserProfile, clawOptions, async ({ body }) => {
  try {
    const { userId } = (body ?? {}) as { userId?: unknown };
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new ContractError(400, { error: 'userId is required' });
    }
    const user = await asNamedUser(userId.trim(), 'internal claw user profile: read the named user, in their workspace', async () =>
      await DatabaseClient.getInstance().user.findUnique({
      where: { id: userId.trim() },
      select: {
        id: true,
        email: true,
        name: true,
        orgMemberId: true,
        workspaceId: true,
        workspace: { select: { orgId: true } },
      },
    }));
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
