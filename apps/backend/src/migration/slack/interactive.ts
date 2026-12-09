/**
 * Slack Migration Interactive Handler
 * Handles modal submission
 */

import { logger } from '../../utils/logger';
import { runMigrationJiraffe } from './slackJiraffeService';
import { runSyncParticipants } from './syncParticipants';
import { submitChannelMigrationFromBot, submitDmMigrationFromBot } from './botSelfServe';

/** What a modal submission answers Slack: close the modal, or show errors on its fields. */
export type SlackInteractionAnswer =
  | { response_action: 'clear' }
  | { response_action: 'errors'; errors: Record<string, string> };

/**
 * A modal submission (the form's `payload` field, Slack's JSON). Every outcome answers 200, as
 * Slack expects; a migration it starts runs in the background, after the modal closes.
 */
export async function handleSlackInteraction(payloadString: string | null): Promise<SlackInteractionAnswer> {
  try {
    if (!payloadString) {
      return { response_action: 'clear' };
    }

    const payload = JSON.parse(payloadString);
    const { type, view, user, container, team } = payload;
    const teamId: string = team?.id ?? '';

    if (type === 'view_submission' && view?.callback_id === 'sync_modal') {
      const values = view.state.values || {};

      // Get channel_id from private_metadata
      let channelId = container?.channel_id;
      if (!channelId && view.private_metadata) {
        try {
          const metadata = JSON.parse(view.private_metadata);
          channelId = metadata.channel_id;
        } catch (e) {
          logger.warn('[Migration] Failed to parse private_metadata', { error: e });
        }
      }

      if (!channelId) {
        logger.error('[Migration] Channel ID not found');
        return { response_action: 'clear' };
      }

      const syncDate: string | undefined = values.sync_date?.sync_date_picker?.selected_date ?? undefined;
      const xyneSpaceChannelId: string | undefined = values.xyne_space_channel_id?.xyne_space_channel_input?.value?.trim();
      if (!xyneSpaceChannelId) {
        return { response_action: 'errors', errors: { xyne_space_channel_id: 'Please enter a Xyne Space channel ID' } };
      }
      if (!user?.id) return { response_action: 'clear' };

      // Requested as a self-serve migration (through the migration gateway); the outcome is DMed to the caller.
      void submitChannelMigrationFromBot({ slackUserId: user.id, teamId, slackChannelId: channelId, xyneChannelId: xyneSpaceChannelId, startDate: syncDate });

      return { response_action: 'clear' };
    }

    if (type === 'view_submission' && view?.callback_id === 'sync_jiraffe_modal') {
      const values = view.state.values || {};

      // Check if at least one field is filled
      const allTicketsChecked =
        values.all_titles_checkbox?.all_titles_checkbox_action?.selected_options?.length > 0;
      const syncDate = values.sync_date?.sync_date_picker?.selected_date;
      const xyneSpaceChannelId = values.xyne_space_channel_id?.xyne_space_channel_input?.value;

      // Validate: at least one of allTicketsChecked or syncDate must be present
      if (!allTicketsChecked && !syncDate) {
        // Return validation error - at least one field must be filled
        return {
          response_action: 'errors',
          errors: {
            sync_date: 'Please select "All tickets" or provide a start date',
            all_titles_checkbox: 'Please select "All tickets" or provide a start date',
          },
        };
      }

      // Get channel_id from private_metadata
      let channelId = container?.channel_id;
      if (!channelId && view.private_metadata) {
        try {
          const metadata = JSON.parse(view.private_metadata);
          channelId = metadata.channel_id;
        } catch (e) {
          logger.warn('[Migration] Failed to parse private_metadata', { error: e });
        }
      }

      // Run migration asynchronously
      void Promise.resolve()
        .then(() =>
          runMigrationJiraffe({
            syncDate,
            allTicketsChecked,
            userId: user?.id,
            channelId,
            xyneSpaceChannelId,
          })
        )
        .catch((error) => {
          logger.error('[Migration] Error processing migration', {
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        });

      return { response_action: 'clear' };
    }

    if (type === 'view_submission' && view?.callback_id === 'sync_participants_modal') {
      const values = view.state.values || {};
      const xyneSpaceChannelId = values.xyne_space_channel_id?.xyne_space_channel_input?.value;

      if (!xyneSpaceChannelId) {
        return {
          response_action: 'errors',
          errors: { xyne_space_channel_id: 'Please enter a Xyne Space channel ID' },
        };
      }

      let channelId = container?.channel_id;
      if (!channelId && view.private_metadata) {
        try {
          const metadata = JSON.parse(view.private_metadata);
          channelId = metadata.channel_id;
        } catch (e) {
          logger.warn('[Migration] Failed to parse private_metadata', { error: e });
        }
      }

      if (!channelId) {
        logger.error('[Migration] Channel ID not found for sync_participants_modal');
        return { response_action: 'clear' };
      }

      void Promise.resolve()
        .then(() =>
          runSyncParticipants({ slackChannelId: channelId, xyneSpaceChannelId, userId: user?.id, teamId })
        )
        .catch((error) => {
          logger.error('[Migration] Error processing sync-participants', {
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        });

      return { response_action: 'clear' };
    }

    if (type === 'view_submission' && view?.callback_id === 'sync_dm_modal') {
      const values = view.state.values || {};

      const userToken = values.user_token?.user_token_input?.value?.trim();

      if (!userToken) {
        return {
          response_action: 'errors',
          errors: { user_token: 'Please enter your personal Slack user token (xoxp-...)' },
        };
      }

      if (!userToken.startsWith('xoxp-') && !userToken.startsWith('xoxe.xoxp-')) {
        return {
          response_action: 'errors',
          errors: { user_token: 'Token must be a user token starting with xoxp- or xoxe.xoxp-' },
        };
      }

      if (!user?.id) return { response_action: 'clear' };

      // Requested as a self-serve DM migration (through the migration gateway); the outcome is DMed to the caller.
      void submitDmMigrationFromBot({ slackUserId: user.id, teamId, userToken });

      return { response_action: 'clear' };
    }

    return { response_action: 'clear' };
  } catch (error) {
    logger.error('[Migration] Error handling modal submission', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return { response_action: 'clear' };
  }
}
