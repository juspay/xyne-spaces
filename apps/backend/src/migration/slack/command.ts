/**
 * Slack Migration Command Handler
 * Handles multiple slash commands: /sync, and others
 */

import { WebClient } from '@slack/web-api';
import { logger } from '../../utils/logger';
import { getSyncModal, getSyncJiraffeModal } from './utils/blockKit';
import { handleSyncParticipantsCommand } from './syncParticipants';
import { config } from '../../config/env';
import { getBotConfigByTeamId } from './slackMigrationBotConfig';
import { UserRepository } from '../../database/repositories/users';
import { UserGroupRepository } from '../../database/repositories/userGroups';
import { UserGroupMappingRepository } from '../../database/repositories/userGroupMappingRepository';
import { handleSyncPinnedMessagesCommand } from './syncPinnedMessagesService';
import { DirectReadBlockedError, migrationGatewayEnabled } from '@/services/migrationGateway';
import { handleSyncDmCommand } from './syncDmService';

/** A slash command's form fields, as Slack sends them (`command`, `team_id`, `user_id`, …). */
export type SlackCommandForm = Record<string, string>;

/** What a slash command answers Slack: an ephemeral message to the caller, or nothing (a modal opened). */
export type SlackCommandAnswer = { response_type: 'ephemeral'; text: string } | undefined;

/** The Slack user is a member of the workspace's migration admin group (by their Xyne account). */
async function isMigrationAdminGroupMember(slackUserId: string, adminGroupId: string): Promise<boolean> {
  const user = await new UserRepository().findByMetadataField('slackId', slackUserId);
  const userGroup = await new UserGroupRepository().findById(adminGroupId);
  if (!user || !userGroup) return false;
  return new UserGroupMappingRepository().exists(adminGroupId, user.id);
}

/**
 * Check if user is authorized to run migration commands: an approved Slack user, or a member of
 * the migration admin group. With neither configured, nobody is.
 */
export async function checkUserAuthorization(
  user_id: string,
  teamId?: string
): Promise<{ authorized: boolean; message?: string }> {
  const botConfig = teamId ? getBotConfigByTeamId(teamId) : null;
  const approvedUsers = botConfig?.migrationApprovals ?? config.slackMigrationApprovals;
  const adminGroupId = botConfig?.migrationAdminGroupId ?? config.slackMigrationAdminGroupId;

  if (!user_id) {
    return {
      authorized: false,
      message: '❌ User ID is required for authorization.',
    };
  }

  if (approvedUsers.includes(user_id)) return { authorized: true };
  if (adminGroupId && (await isMigrationAdminGroupMember(user_id, adminGroupId))) return { authorized: true };

  if (approvedUsers.length === 0) {
    if (!adminGroupId) logger.warn('[Migration] No approved users or admin group configured; command refused', { teamId });
    return {
      authorized: false,
      message: ':sadblob: You are not authorized to perform this action.\n\nNo approved users are set up for this workspace yet. Please contact your Xyne admin.',
    };
  }

  let messageText = ':sadblob: You are not authorized to perform this action.\n\n';
  messageText += 'Approved users:\n';
  messageText += approvedUsers.map((userId: string) => `<@${userId}>`).join(',');
  messageText += '\n\nPlease contact them to run this migration.';
  return {
    authorized: false,
    message: messageText,
  };
}

/**
 * Handle /sync command - opens sync modal
 */
async function handleSyncCommand(form: SlackCommandForm): Promise<SlackCommandAnswer> {
  try {
    const { trigger_id, channel_id, user_id, team_id } = form;

    const token = getBotConfigByTeamId(team_id).slackBotToken;
    if (!token) {
      logger.error('[Migration] slackBotToken is not set for team', { team_id });
      return {
        response_type: 'ephemeral',
        text: 'Slack integration is not configured.',
      };
    }

    // Check authorization
    const authResult = await checkUserAuthorization(user_id, team_id);
    if (!authResult.authorized) {
      logger.warn('[Migration] Unauthorized user attempted /sync command', { user_id, team_id });
      return {
        response_type: 'ephemeral',
        text: authResult.message || 'You are not authorized to perform this action.',
      };
    }

    const client = new WebClient(token);
    const modalView = getSyncModal(channel_id);

    await client.views.open({
      trigger_id,
      view: modalView,
    });

    return undefined;
  } catch (error) {
    logger.error('[Migration] Error handling /sync command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      response_type: 'ephemeral',
      text: 'Failed to open modal. Please try again.',
    };
  }
}

/**
 * Handle /sync-jiraffe command - opens sync jiraffe modal
 */
async function handleSyncJiraffeCommand(form: SlackCommandForm): Promise<SlackCommandAnswer> {
  try {
    const { trigger_id, channel_id, user_id, team_id } = form;

    // Reads Slack threads and Jiraffe directly: refused while the migration gateway is on.
    if (migrationGatewayEnabled()) {
      return { response_type: 'ephemeral', text: new DirectReadBlockedError('/sync-jiraffe').message };
    }

    const token = getBotConfigByTeamId(team_id).slackBotToken;
    if (!token) {
      logger.error('[Migration] slackBotToken is not set for team', { team_id });
      return {
        response_type: 'ephemeral',
        text: 'Slack integration is not configured.',
      };
    }

    // Check authorization
    const authResult = await checkUserAuthorization(user_id, team_id);
    if (!authResult.authorized) {
      logger.warn('[Migration] Unauthorized user attempted /sync-jiraffe command', { user_id, team_id });
      return {
        response_type: 'ephemeral',
        text: authResult.message || 'You are not authorized to perform this action.',
      };
    }

    const client = new WebClient(token);
    const modalView = getSyncJiraffeModal(channel_id);

    await client.views.open({
      trigger_id,
      view: modalView,
    });

    return undefined;
  } catch (error) {
    logger.error('[Migration] Error handling /sync-jiraffe command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      response_type: 'ephemeral',
      text: 'Failed to open modal. Please try again.',
    };
  }
}

/**
 * A slash command, routed by its name (`/sync`, `/sync-jiraffe`, …). Every outcome answers 200,
 * as Slack expects; a failure is an ephemeral message to the caller.
 */
export async function handleSlackCommand(form: SlackCommandForm): Promise<SlackCommandAnswer> {
  try {
    const { command } = form;

    if (!command) {
      logger.warn('[Migration] No command specified in request');
      return {
        response_type: 'ephemeral',
        text: '❌ No command specified.',
      };
    }

    // Route to appropriate handler based on command
    switch (command) {
      case '/sync':
        return await handleSyncCommand(form);

      case '/sync-jiraffe':
        return await handleSyncJiraffeCommand(form);

      case '/sync-participants':
        return await handleSyncParticipantsCommand(form);

      case '/sync-pinned-messages':
        return await handleSyncPinnedMessagesCommand(form);

      case '/sync-dm':
        return await handleSyncDmCommand(form);

      default:
        logger.warn('[Migration] Unknown command received', { command });
        return {
          response_type: 'ephemeral',
          text: `❌ Unknown command: ${command}\n\nAvailable commands: /sync, /sync-jiraffe, /sync-pinned-messages, /sync-participants, /sync-dm`,
        };
    }
  } catch (error) {
    logger.error('[Migration] Error routing command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      response_type: 'ephemeral',
      text: 'Failed to process command. Please try again.',
    };
  }
}
