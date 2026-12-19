import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { addTestChannelParticipantsData } from '@/bypassAcl/testAuthServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { ContractError, controller } from '@/framework/api';

/**
 * Test-only fixture endpoints, mounted under /api/test/* only when
 * config.isTestEnv. @security NEVER expose in production.
 */
export class TestFixturesController {
  /**
   * Add participants to a channel without going through the UI. Delegates to
   * ChannelParticipantRepository.addParticipant -- the same call createChannel
   * uses -- so participant, channelUserStatus and channelStats.participantCount
   * all land the way the product writes them.
   */
  addChannelParticipants = controller(api.test.channelParticipants, async (input) => {
    const requestId = `TEST_FIXTURE_PARTICIPANTS_${Date.now()}`;

    try {
      if (!config.isTestEnv) {
        throw new ContractError(403, {
          error: 'Forbidden',
          message: 'Test fixture endpoints are only available when NODE_ENV=test',
        });
      }

      const { channelId, emails } = input.body as { channelId?: unknown; emails?: unknown };

      if (typeof channelId !== 'string' || !channelId) {
        throw new ContractError(400, { error: 'Invalid request', message: 'channelId is required' });
      }

      if (!Array.isArray(emails) || emails.length === 0) {
        throw new ContractError(400, {
          error: 'Invalid request',
          message: 'emails must be a non-empty array',
        });
      }

      // A test-only route with no session: find the channel's workspace, then add the
      // participants inside that workspace, as createChannel does in a real request.
      const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'channel', { id: channelId }).catch(() => null);
      if (!workspaceId) {
        throw new ContractError(404, { error: 'Channel not found', message: `No channel with id ${channelId}` });
      }
      const users = await addTestChannelParticipantsData(channelId, workspaceId, emails as string[]);

      logger.info(
        `[${requestId}] Added ${users.length} participant(s) to channel ${channelId}: ${users
          .map((u) => u.email)
          .join(', ')}`
      );

      return {
        success: true as const,
        message: 'Participants added',
        channelId,
        added: users.map((u) => ({ userId: u.id, email: u.email })),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[${requestId}] Failed to add channel participants:`, error);

      throw new ContractError(500, {
        error: 'Failed to add channel participants',
        message: 'Internal server error',
      });
    }
  });
}
