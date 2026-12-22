import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { listClawAgentsInChannel } from '@/services/channelClawAgentService';
import { logger } from '@/utils/logger';

/** GET /xyne-ai/channel-agents/:channelId: the claw agents in a channel (was inline in routes/xyneAI.ts). */
export const listChannelAgents = controller(api.xyneAi.channelAgents, async (input) => {
  try {
    const { channelId } = input.params;
    if (!channelId) {
      throw new ContractError(400, { error: 'channelId is required' });
    }
    const requesterUserId = input.user?.id;
    const workspaceId = input.user?.workspaceId;
    if (!requesterUserId || !workspaceId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }
    const agents = await listClawAgentsInChannel(channelId, requesterUserId, workspaceId);
    return { agents };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[xyne-ai] Failed to list channel claw agents:', error);
    throw new ContractError(500, { error: 'Failed to list channel claw agents' });
  }
});
