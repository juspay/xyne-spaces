/**
 * /sync-dm command handler: opens the modal that takes the caller's Slack user token. Its
 * submission (interactive.ts) requests a self-serve DM migration of every DM the token can read
 * (botSelfServe.ts), collected through the migration gateway and imported once an admin approves.
 */

import { WebClient } from '@slack/web-api';
import { logger } from '../../utils/logger';
import { checkUserAuthorization, type SlackCommandAnswer, type SlackCommandForm } from './command';
import { getSyncDmModal } from './utils/blockKit';
import { getBotConfigByTeamId } from './slackMigrationBotConfig';

export async function handleSyncDmCommand(form: SlackCommandForm): Promise<SlackCommandAnswer> {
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

    const authResult = await checkUserAuthorization(user_id, team_id);
    if (!authResult.authorized) {
      logger.warn('[Migration] Unauthorized user attempted /sync-dm command', { user_id, team_id });
      return {
        response_type: 'ephemeral',
        text: authResult.message || 'You are not authorized to perform this action.',
      };
    }

    const client = new WebClient(token);
    await client.views.open({
      trigger_id,
      view: getSyncDmModal(channel_id),
    });

    return undefined;
  } catch (error) {
    logger.error('[Migration] Error handling /sync-dm command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      response_type: 'ephemeral',
      text: 'Failed to open modal. Please try again.',
    };
  }
}
