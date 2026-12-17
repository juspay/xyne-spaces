import { ChannelRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { asSystem } from '@/bypassAcl/base';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ContractError, controller } from '@/framework/api';

/**
 * Test-only fixture endpoints, mounted under /api/test/* only when
 * config.isTestEnv. @security NEVER expose in production.
 */
export class TestFixturesController {
  private channelParticipantRepository: ChannelParticipantRepository;

  constructor() {
    this.channelParticipantRepository = new ChannelParticipantRepository();
  }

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

      // A test-only route with no session: the channel's workspace is not known until it is
      // looked up, and addParticipant writes workspaceId explicitly, so this runs as system.
      const users = await asSystem(
        ['Channel', 'User', 'ChannelParticipant', 'ChannelUserStatus', 'ChannelStats'],
        'test fixture: add participants to a channel without the UI',
        async () => {
          const db = DatabaseClient.getInstance();

          const channel = await db.channel.findUnique({ where: { id: channelId } });
          if (!channel) {
            throw new ContractError(404, {
              error: 'Channel not found',
              message: `No channel with id ${channelId}`,
            });
          }

          // Email is not unique on User (one row per workspace), so scope the
          // lookup to the channel's workspace and resolve everyone up front.
          const channelUsers = await db.user.findMany({
            where: { email: { in: emails as string[] }, workspaceId: channel.workspaceId },
            select: { id: true, email: true },
          });

          const found = new Set(channelUsers.map((u) => u.email));
          const missing = (emails as string[]).filter((email) => !found.has(email));
          if (missing.length > 0) {
            throw new ContractError(400, {
              error: 'Unknown user email(s)',
              message: `Not found in workspace ${channel.workspaceId}: ${missing.join(', ')}`,
            });
          }

          for (const user of channelUsers) {
            await this.channelParticipantRepository.addParticipant(channelId, user.id, ChannelRole.MEMBER);
          }
          return channelUsers;
        },
      );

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
