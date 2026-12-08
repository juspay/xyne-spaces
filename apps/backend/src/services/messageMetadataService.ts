import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import {
  parseReactionsMd,
  serializeReactionsMd,
  addReactionToData,
  removeReactionFromData,
  serializeRepliesMd,
} from '@xyne/shared';
import { initialMessageMdTemplate, parentMessageMdTemplate, repliesMdAddReplierTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import type { Db } from '@/database/db';
import { composeSafe } from '@/services/encryption/sealedBuilder';

export class MessageMetadataService {
  constructor(private prisma: Db) {}

  /**
   * Add a reaction to message's reactions_md
   * Called when a reaction is created
   */
  async addReaction(messageId: string, emojiName: string, userId: string): Promise<void> {
    const message = await this.prisma.message.findUnique({
      where: { messageId },
      select: { reactions_md: true }
    });

    const data = parseReactionsMd(message?.reactions_md);
    const updatedData = addReactionToData(data, emojiName, userId);
    const updatedMd = serializeReactionsMd(updatedData);

    await this.prisma.message.update({
      where: { messageId },
      data: { reactions_md: updatedMd }
    });

    logger.info('[MessageMetadataService] Added reaction to reactions_md', {
      messageId, emojiName, userId
    });
  }

  /**
   * Remove a reaction from message's reactions_md
   * Called when a reaction is deleted
   * Returns true if any reactions remain, false if empty
   */
  async removeReaction(messageId: string, emojiName: string, userId: string): Promise<boolean> {
    const message = await this.prisma.message.findUnique({
      where: { messageId },
      select: { reactions_md: true }
    });

    const data = parseReactionsMd(message?.reactions_md);
    const updatedData = removeReactionFromData(data, emojiName, userId);
    const updatedMd = serializeReactionsMd(updatedData);

    await this.prisma.message.update({
      where: { messageId },
      data: { reactions_md: updatedMd }
    });

    const hasReactions = Object.keys(updatedData).length > 0;

    logger.info('[MessageMetadataService] Removed reaction from reactions_md', {
      messageId, emojiName, userId, hasReactions
    });

    return hasReactions;
  }

  /**
   * replies_md with `replierUserId` added. It is sealed, so compose builds it; `current` is the
   * stored one, and the result is that same box when the replier is already its latest.
   */
  async buildRepliesMdAfterReply(
    currentMd: UnreadableString | null | undefined,
    replierUserId: string,
    workspaceId: string,
  ): Promise<UnreadableString> {
    const result = await composeSafe(
      { template: repliesMdAddReplierTemplate, inputs: { repliesMd: currentMd ?? null, replierId: replierUserId }, current: currentMd ?? null },
      { workspaceId },
    );
    if (!result.unchanged) return result.value;
    if (!currentMd) throw new Error('replies_md: compose returned unchanged without a current value');
    return currentMd;
  }


  /**
   * Rebuild replies_md from remaining replies in the conversation
   * Returns latest reply metadata and whether any replies remain
   */
  async rebuildRepliesMetadata(conversationId: string): Promise<{
    hasReplies: boolean;
    latestReplyMessageId: string | null;
    latestReplierId: string | null;
  }> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { conversationId },
      select: { initialMessageId: true }
    });

    if (!conversation?.initialMessageId) {
      return { hasReplies: false, latestReplyMessageId: null, latestReplierId: null };
    }

    const replies = await this.prisma.message.findMany({
      where: {
        conversationId,
        isDeleted: false,
        messageId: { not: conversation.initialMessageId }
      },
      orderBy: { createdAt: 'asc' },
      select: { messageId: true, senderId: true }
    });

    let repliers: string[] = [];
    for (const reply of replies) {
      repliers = repliers.filter(id => id !== reply.senderId);
      repliers.push(reply.senderId);
    }

    const updatedMd = serializeRepliesMd({ repliers });

    await this.prisma.conversation.update({
      where: { conversationId },
      data: { replies_md: updatedMd }
    });

    const latestReply = replies[replies.length - 1];
    const hasReplies = repliers.length > 0;

    logger.info('[MessageMetadataService] Rebuilt replies_md', {
      conversationId,
      hasReplies
    });

    return {
      hasReplies,
      latestReplyMessageId: latestReply?.messageId ?? null,
      latestReplierId: latestReply?.senderId ?? null
    };
  }
  /**
   * Sync initial_message_md on a conversation from the initial message
   */
  async syncInitialMessageMd(conversationId: string): Promise<void> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { conversationId },
      select: { initialMessageId: true, initial_message_md: true, workspaceId: true },
    });

    if (!conversation?.initialMessageId) return;

    const message = await this.prisma.message.findUnique({
      where: { messageId: conversation.initialMessageId },
    });

    if (!message) return;

    // The message's content and the md are sealed: compose builds it, and says when it is unchanged.
    const result = await composeSafe(
      {
        template: initialMessageMdTemplate,
        inputs: {
          messageId: message.messageId,
          conversationId: message.conversationId,
          workspaceId: message.workspaceId,
          senderId: message.senderId,
          content: message.content,
          msgType: message.msgType,
          createdAt: message.createdAt.getTime(),
          hasAttachment: message.hasAttachment,
          edited: message.edited,
          isDeleted: message.isDeleted,
          showInChannel: message.showInChannel,
          visibleTo: message.visibleTo,
          metadata: message.metadata,
          nudgeCount: message.nudgeCount,
          isSent: message.isSent,
          reactions_md: message.reactions_md,
          link_preview_md: message.link_preview_md,
          childConversationId: message.childConversationId,
        },
        current: conversation.initial_message_md,
      },
      { workspaceId: conversation.workspaceId },
    );
    if (result.unchanged) return;

    await this.prisma.conversation.update({
      where: { conversationId },
      data: { initial_message_md: result.value },
    });

    logger.info('[MessageMetadataService] Synced initial_message_md', { conversationId });
  }

  /**
   * Sync parent_message_md on a conversation from the parent message
   */
  async syncParentMessageMd(conversationId: string): Promise<void> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { conversationId },
      select: { parentMessageId: true, parent_message_md: true, workspaceId: true },
    });

    if (!conversation?.parentMessageId) return;

    const message = await this.prisma.message.findUnique({
      where: { messageId: conversation.parentMessageId },
      select: {
        messageId: true,
        conversationId: true,
        senderId: true,
        content: true,
        msgType: true,
        createdAt: true,
      },
    });

    if (!message) return;

    // The message's content and the md are sealed: compose builds it, and says when it is unchanged.
    const result = await composeSafe(
      {
        template: parentMessageMdTemplate,
        inputs: {
          messageId: message.messageId,
          conversationId: message.conversationId,
          senderId: message.senderId,
          content: message.content,
          msgType: message.msgType,
          createdAt: message.createdAt.getTime(),
        },
        current: conversation.parent_message_md,
      },
      { workspaceId: conversation.workspaceId },
    );
    if (result.unchanged) return;

    await this.prisma.conversation.update({
      where: { conversationId },
      data: { parent_message_md: result.value },
    });

    logger.info('[MessageMetadataService] Synced parent_message_md', { conversationId });
  }
}

export const messageMetadataService = new MessageMetadataService(db);
