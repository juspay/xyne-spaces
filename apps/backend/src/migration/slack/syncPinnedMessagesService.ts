// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
/*
import { WebClient } from '@slack/web-api';
import { Request, Response } from 'express';
import { logger } from '../../utils/logger';
import { fetchPinnedMessageTimestamps } from './utils/extractConversation';
import { postMessage } from './utils/postMessage';
import { checkUserAuthorization } from './command';
import { getBotConfigByTeamId } from './slackMigrationBotConfig';
import { ExternalSourceRepository } from '../../database/repositories/externalSourceRepository';
import { ExternalMessageRepository } from '../../database/repositories/externalMessageRepository';
import { MessageRepository } from '../../database/repositories/messageRepository';
import { ConversationRepository } from '../../database/repositories/conversationRepository';
import { config } from '@/config/env';

export async function handleSyncPinnedMessagesCommand(req: Request, res: Response): Promise<Response> {
  try {
    const { channel_id, user_id, team_id } = req.body;

    const authResult = await checkUserAuthorization(user_id, team_id);
    if (!authResult.authorized) {
      logger.warn('[Migration] Unauthorized user attempted /sync-pinned-messages command', { user_id });
      return res.status(200).json({
        response_type: 'ephemeral',
        text: authResult.message || 'You are not authorized to perform this action.',
      });
    }

    const botToken = getBotConfigByTeamId(team_id).slackBotToken;

    res.status(200).json({ response_type: 'ephemeral', text: '🔄 Syncing pinned messages...' });

    Promise.resolve()
      .then(() => syncPinnedMessages({ slackChannelId: channel_id, botToken }))
      .catch((error) => {
        logger.error('[Migration] Error syncing pinned messages', {
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });

    return res;
  } catch (error) {
    logger.error('[Migration] Error handling /sync-pinned-messages command', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return res.status(200).json({
      response_type: 'ephemeral',
      text: 'Failed to sync pinned messages. Please try again.',
    });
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

  const client = new WebClient(token);
  const pinnedTs = await fetchPinnedMessageTimestamps(client, slackChannelId);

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
*/
