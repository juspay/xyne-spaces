import { expandMentionShorthand, MessageType } from '@xyne/shared';
import { api, derivedNames, requestContractOf, UnreadableString, type RequestContract } from '@xyne/spec';
import { buildBotMarkdown } from '@/apps/core/botMessageContent';
import { findOrCreateConversation } from '@/apps/core/conversationUtils';
import { ContentFormat } from '@/apps/types';
import { unifiedDMService } from '@/bots/unified/services/unified-dm-service';
import { syncReactionCopyInWorkspace } from '@/bypassAcl/apiRouteServices';
import { repositories } from '@/database/repositories';
import { ContractError } from '@/framework/api';
import { deriveFactsFromPlaintext } from '@/services/encryption/facts';
import { logger } from '@/utils/logger';
import { addReactionAsUser } from './reactionService';
import type { TwinReplyDraft } from './twinReplyDraft';

type Target = { channelId: string; conversationId?: string };

/** The facts postMessage derives from its text (mentions, emoji shortcodes). */
const messageFacts = derivedNames(requestContractOf(api.apps.chat.postMessage) as RequestContract);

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

/** Posts markdown as the person (a USER message). */
async function post(target: Target, userId: string, markdownText: string): Promise<void> {
  const channel = await repositories.channels.findById(target.channelId);
  if (!channel) throw new ContractError(404, { error: 'Channel not found' });
  const facts = deriveFactsFromPlaintext({ markdownText }, messageFacts)?.fields.markdownText;
  await findOrCreateConversation(
    target.channelId,
    userId,
    await buildBotMarkdown(UnreadableString.make(markdownText), facts, channel.workspaceId),
    true,
    target.conversationId,
    undefined,
    MessageType.USER,
    { contentFormat: ContentFormat.MARKDOWN },
    facts ? { version: 2, fields: { content: facts } } : undefined,
  );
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
  if (draft.action !== 'reply' && draft.sourceMessageId && draft.emoji) {
    try {
      await addReactionAsUser(draft.sourceMessageId, userId, draft.emoji.trim(), syncReactionCopyInWorkspace);
    } catch (error) {
      if (!willReply) throw error;
      logger.warn('[twin-delivery] reaction failed, still sending the reply', { error });
    }
  }
  const text = willReply ? editedMessage?.trim() || draft.message?.trim() : undefined;
  if (!text) return undefined;

  const target = await targetOf(draft, userId);
  await post(target, userId, expandMentionShorthand(text));
  return target;
}
