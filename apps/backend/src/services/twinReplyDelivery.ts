import { expandMentionShorthand } from '@xyne/shared';
import { ChatController } from '@/apps/controllers/chatController';
import { unifiedDMService } from '@/bots/unified/services/unified-dm-service';
import { reactAsNamedUser } from '@/bypassAcl/apiRouteServices';
import { MessageRepository } from '@/database/repositories/messageRepository';
import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import type { TwinReplyDraft } from './twinReplyDraft';

type Target = { channelId: string; conversationId?: string };

const messageRepository = new MessageRepository();

/** Where the reply goes: a thread, or a new message in a channel or DM. Unknown kinds go to the origin thread. */
async function targetOf(draft: TwinReplyDraft, userId: string): Promise<Target> {
  switch (draft.destinationKind) {
    case 'dm':
    case 'dm_sender': {
      const other = draft.destinationKind === 'dm' ? draft.destinationUserId : draft.senderId;
      if (!other) throw new ContractError(400, { error: "Couldn't resolve who to DM" });
      return { channelId: await unifiedDMService.getOrCreateDirectMessage(userId, other, draft.workspaceId) };
    }
    case 'origin_channel':
      return { channelId: draft.channelId };
    case 'channel':
      return { channelId: draft.destinationChannelId ?? draft.channelId };
    case 'thread':
      if (draft.destinationChannelId && draft.destinationConversationId) {
        return { channelId: draft.destinationChannelId, conversationId: draft.destinationConversationId };
      }
  }
  return { channelId: draft.channelId, conversationId: draft.conversationId };
}

/** Reacts as the user, to a message they can read. */
async function react(draft: TwinReplyDraft, userId: string): Promise<void> {
  if (!draft.sourceMessageId || !draft.emoji) return;
  if (!(await messageRepository.getConversationIdByMessageId(draft.sourceMessageId))) {
    throw new ContractError(404, { error: 'Message not found' });
  }
  await reactAsNamedUser(userId, draft.sourceMessageId, draft.emoji.trim());
}

/**
 * Delivers a twin reply draft its owner approved: reacts to the message and/or posts the reply
 * (`editedMessage` when the owner changed it). Runs in the owner's own request, so their access
 * decides what they can post to. Answers where the reply went; throws when it could not be sent.
 */
export async function deliverTwinReply(
  draft: TwinReplyDraft,
  userId: string,
  editedMessage?: string,
): Promise<Target | undefined> {
  const willReply = draft.action !== 'react';
  if (draft.action !== 'reply') {
    try {
      await react(draft, userId);
    } catch (error) {
      if (!willReply) throw error;
      logger.warn('[twin-delivery] reaction failed, still sending the reply', { error });
    }
  }
  const text = willReply ? editedMessage?.trim() || draft.message?.trim() : undefined;
  if (!text) return undefined;

  const target = await targetOf(draft, userId);
  await new ChatController().postAsUser(userId, {
    ...target,
    markdownText: expandMentionShorthand(text),
    metadata: { contentFormat: 'markdown' },
  });
  return target;
}
