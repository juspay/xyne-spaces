import { logger } from '../../utils/logger';
import { slackPinnedTimestamps } from './slackSource';
import { postMessage } from './utils/postMessage';
import { checkUserAuthorization, type SlackCommandAnswer, type SlackCommandForm } from './command';
import { getBotConfigByTeamId } from './slackMigrationBotConfig';
import { ExternalSourceRepository } from '../../database/repositories/externalSourceRepository';
import { ExternalMessageRepository } from '../../database/repositories/externalMessageRepository';
import { MessageRepository } from '../../database/repositories/messageRepository';
import { ConversationRepository } from '../../database/repositories/conversationRepository';
import { config } from '@/config/env';

export async function handleSyncPinnedMessagesCommand(form: SlackCommandForm): Promise<SlackCommandAnswer> {
  try {
    const { channel_id, user_id, team_id } = form;

    const authResult = await checkUserAuthorization(user_id, team_id);
    if (!authResult.authorized) {
      logger.warn('[Migration] Unauthorized user attempted /sync-pinned-messages command', { user_id });
      return {
        response_type: 'ephemeral',
        text: authResult.message || 'You are not authorized to perform this action.',
      };
    }

    const botToken = getBotConfigByTeamId(team_id).slackBotToken;

    // Runs in the background: Slack needs its answer within 3 seconds.
    void Promise.resolve()
      .then(() => syncPinnedMessages({ slackChannelId: channel_id, botToken }))
      .catch((error) => {
        logger.error('[Migration] Error syncing pinned messages', {
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });

    return { response_type: 'ephemeral', text: '🔄 Syncing pinned messages...' };
  } catch (error) {
    logger.error('[Migration] Error handling /sync-pinned-messages command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      response_type: 'ephemeral',
      text: 'Failed to sync pinned messages. Please try again.',
    };
  }
}

export async function syncPinnedMessages({
  slackChannelId,
  botToken,
}: {
  slackChannelId: string;
  botToken?: string;
}): Promise<void> {
  const externalSourceRepo = new ExternalSourceRepository();
  const externalMessageRepo = new ExternalMessageRepository();
  const messageRepo = new MessageRepository();
  const conversationRepo = new ConversationRepository();

  // A Slack channel can be migrated into several Xyne channels/workspaces, each
  // with its own migration source. Pin the message in every one of them.
  const externalSources = await externalSourceRepo.findSlackMigrationSourcesByChannel(slackChannelId);
  if (externalSources.length === 0) {
    await postMessage({ channelId: slackChannelId, text: '❌ This channel has not been migrated yet. Run `/sync` first.', botToken });
    return;
  }

  const token = botToken || config.slackBotToken;
  if (!token) {
    logger.error('[SyncPins] No bot token available');
    await postMessage({ channelId: slackChannelId, text: '❌ Slack integration is not configured.', botToken });
    return;
  }

  let pinnedTs: Set<string>;
  try {
    pinnedTs = await slackPinnedTimestamps(token, slackChannelId);
  } catch (error) {
    logger.error('[SyncPins] Failed to fetch pinned messages', { slackChannelId, error: error instanceof Error ? error.message : String(error) });
    await postMessage({ channelId: slackChannelId, text: '❌ Could not read this channel’s pinned messages. Please try again.', botToken });
    return;
  }

  if (pinnedTs.size === 0) {
    await postMessage({ channelId: slackChannelId, text: '✅ No pinned messages found in this channel.', botToken });
    return;
  }

  let pinnedCount = 0;
  let skippedCount = 0;

  // Each pinned Slack message maps to one migrated record per source. A message
  // absent from a given source is not a hard skip — it may live in another
  // source — so only count it skipped when no source has it.
  for (const ts of pinnedTs) {
    let pinnedInAnySource = false;

    for (const externalSource of externalSources) {
      const externalMessage = await externalMessageRepo.findByExternalId(externalSource.id, ts);
      if (!externalMessage?.entityId) {
        continue;
      }

      const message = await messageRepo.findById(externalMessage.entityId);
      if (!message) {
        logger.warn('[SyncPins] Message record not found', { entityId: externalMessage.entityId });
        continue;
      }

      await conversationRepo.update(message.conversationId, { pinned: true });
      pinnedInAnySource = true;
    }

    if (pinnedInAnySource) {
      pinnedCount++;
    } else {
      logger.warn('[SyncPins] Pinned message not found in migration records', { ts, slackChannelId });
      skippedCount++;
    }
  }

  logger.info('[SyncPins] Pin sync complete', {
    slackChannelId,
    sources: externalSources.length,
    pinnedCount,
    skippedCount,
  });

  const skippedNote = skippedCount > 0 ? ` ${skippedCount} message(s) skipped (pinned after migration window).` : '';
  await postMessage({ channelId: slackChannelId, text: `✅ Pinned ${pinnedCount} conversation(s).${skippedNote}`, botToken });
}
