import { Request, Response } from 'express';
import '../types/express';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import {
  getAgentConversationPreview,
  getPreShareStatus,
  shareAgentConversationToChannel,
  ShareAgentConversationError,
  type ShareErrorCode,
} from '@/services/shareAgentConversationService';

const ERROR_STATUS: Record<ShareErrorCode, number> = {
  CHANNEL_NOT_FOUND: 404,
  NOT_A_CHANNEL_MEMBER: 403,
  INVALID_TARGET_CHANNEL: 422,
  CHANNEL_ARCHIVED: 409,
  RESHARE_CONFIRMATION_REQUIRED: 409,
  EMPTY_TRANSCRIPT: 422,
  TRANSCRIPT_TOO_LARGE: 413,
  TRANSCRIPT_NOT_OPENED: 422,
  NO_NEW_MESSAGES: 409,
  ADD_AGENT_FORBIDDEN: 403,
  AGENT_NOT_INSTALLED: 422,
  SHARING_DISABLED: 403,
};

/** handleError's answer for a typed route: the refusal to throw (a ContractError passes through). */
function shareFailure(error: unknown, context: string): ContractError {
  if (error instanceof ContractError) return error;
  if (error instanceof ShareAgentConversationError) {
    return new ContractError(ERROR_STATUS[error.code], { error: error.message, code: error.code });
  }
  logger.error(`[shareAgentConversation] ${context} failed`, { error });
  return new ContractError(500, { error: 'Failed to share agent conversation' });
}

function handleError(res: Response, error: unknown, context: string): void {
  if (error instanceof ShareAgentConversationError) {
    res.status(ERROR_STATUS[error.code]).json({ error: error.message, code: error.code });
    return;
  }
  logger.error(`[shareAgentConversation] ${context} failed`, { error });
  res.status(500).json({ error: 'Failed to share agent conversation' });
}

export class ShareAgentConversationController {
  getStatus = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const workspaceId = req.user!.workspaceId;
      const { channelId } = req.params;
      const agentSlug = String(req.query.agentSlug ?? '');
      const sourceConversationId = String(req.query.sourceConversationId ?? '');
      const activePathTipMessageId = req.query.activePathTipMessageId
        ? String(req.query.activePathTipMessageId)
        : null;

      if (!channelId || !agentSlug || !sourceConversationId) {
        res
          .status(400)
          .json({ error: 'channelId, agentSlug and sourceConversationId are required' });
        return;
      }
      if (!workspaceId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const status = await getPreShareStatus({
        agentSlug,
        sourceConversationId,
        targetChannelId: channelId,
        activePathTipMessageId,
        userId,
        workspaceId,
      });
      res.status(200).json(status);
    } catch (error) {
      handleError(res, error, 'getStatus');
    }
  };

  /** GET /api/xyne-ai/agent-conversation-preview */
  getPreview = controller(api.xyneAi.agentConversationPreview, async (input) => {
    try {
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId;
      const agentSlug = String(input.query.agentSlug ?? '');
      const sourceConversationId = String(input.query.sourceConversationId ?? '');

      if (!agentSlug || !sourceConversationId) {
        throw new ContractError(400, { error: 'agentSlug and sourceConversationId are required' });
      }
      if (!workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      return await getAgentConversationPreview({
        agentSlug,
        sourceConversationId,
        userId,
        workspaceId,
      });
    } catch (error) {
      throw shareFailure(error, 'getPreview');
    }
  });

  /** POST /api/channels/:channelId/share-agent-conversation: 201 with the share result. */
  share = controller(api.channels.shareAgentConversation, async (input, reply) => {
    try {
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId;
      const { channelId } = input.params;
      const {
        agentSlug,
        sourceConversationId,
        addAgentConfirmed,
        reShareConfirmed,
        shareOperationId,
        note,
        contents,
      } = input.body ?? {};

      if (!channelId || !agentSlug || !sourceConversationId) {
        throw new ContractError(400, { error: 'channelId, agentSlug and sourceConversationId are required' });
      }
      if (!workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const result = await shareAgentConversationToChannel({
        agentSlug: String(agentSlug),
        sourceConversationId: String(sourceConversationId),
        targetChannelId: channelId,
        userId,
        workspaceId,
        addAgentConfirmed: Boolean(addAgentConfirmed),
        reShareConfirmed: Boolean(reShareConfirmed),
        shareOperationId: shareOperationId ? String(shareOperationId) : undefined,
        ...(typeof note === 'string' ? { note } : {}),
        ...(contents ? { contents } : {}),
      });
      reply.status(201);
      return result;
    } catch (error) {
      throw shareFailure(error, 'share');
    }
  });
}

export const shareAgentConversationController = new ShareAgentConversationController();
