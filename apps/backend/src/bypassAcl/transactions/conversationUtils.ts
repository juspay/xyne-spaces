import { transaction } from '../base';
import { db } from '@/database/client';
import type { Prisma } from '@prisma/client';
import { AttachmentEntityType, MessageType } from '@xyne/shared';
import { deleteMessageSearchRow } from '@/bypassAcl/searchIndexServices';
import { revokeGrantsOnRemoval } from '@/services/dlp/grantRevocation';


/**
 * Deletes the caller's message. Its thread goes with it only when nothing of anyone else's is left
 * there: the ACL lets a caller delete their own messages and system ones.
 */
export function deleteConversationMessageTx(messageId: string, actorUserId: string) {
  return transaction(['Conversation', 'ConversationParticipant', 'Message', 'MessageAttachment', 'PiiRevealGrant', 'Reaction', 'ReactionCount', 'Ticket'], 'deleteConversationMessage: message delete with attachments, reactions and conversation cleanup must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const currentMessage = await tx.message.findUnique({
      where: { messageId },
      select: { messageId: true, isDeleted: true, conversationId: true },
    });
    if (!currentMessage || currentMessage.isDeleted) {
      return { mutated: false, hardDeleted: false, softDeleted: false };
    }

    const currentConversation = await tx.conversation.findUnique({
      where: { conversationId: currentMessage.conversationId },
      select: { conversationId: true, initialMessageId: true, replyCount: true },
    });
    if (!currentConversation) throw new Error(`Conversation not found: ${currentMessage.conversationId}`);

    // Asked of the thread, not of `message`: reading messages leaves out the ones hidden from the
    // caller (visibleTo), and the thread would look empty.
    const threadMatches = async (messages: Prisma.MessageListRelationFilter): Promise<boolean> =>
      (await tx.conversation.count({
        where: { conversationId: currentConversation.conversationId, messages },
      })) > 0;
    const hasOtherMessages = await threadMatches({ some: { messageId: { not: messageId } } });
    const isInitialMessage = currentConversation.initialMessageId === messageId;
    // A ticket thread must outlive its messages: Ticket.conversation is a required relation, so
    // hard-deleting the conversation would throw P2014. Tombstone the initial message instead.
    const hasTicket =
      (await tx.ticket.count({ where: { conversationId: currentConversation.conversationId } })) > 0;
    const shouldSoftDelete = isInitialMessage && (hasOtherMessages || hasTicket);

    await tx.messageAttachment.deleteMany({
      where: { entityId: messageId, entityType: AttachmentEntityType.CHAT },
    });
    await tx.reaction.deleteMany({ where: { messageId } });
    await tx.reactionCount.deleteMany({ where: { messageId } });
    await deleteMessageSearchRow(tx, messageId);

    if (shouldSoftDelete) {
      const updateResult = await tx.message.updateMany({
        where: { messageId, isDeleted: false },
        data: { isDeleted: true, content: '', hasAttachment: false, edited: false, link_preview_md: '' },
      });
      return { mutated: updateResult.count === 1, hardDeleted: false, softDeleted: updateResult.count === 1 };
    }

    const deleteCount = await tx.message.deleteMany({ where: { messageId, isDeleted: false } });
    if (deleteCount.count !== 1) {
      return { mutated: false, hardDeleted: false, softDeleted: false };
    }

    // What is left may be only the thread's own deleted first message. It goes too if it was the
    // caller's; someone else's stays, and the thread with it.
    const onlyDeletedInitialLeft =
      !hasTicket &&
      hasOtherMessages &&
      (await threadMatches({
        every: { messageId: currentConversation.initialMessageId, isDeleted: true },
      }));
    if (onlyDeletedInitialLeft) {
      await tx.message.deleteMany({ where: { messageId: currentConversation.initialMessageId } });
    }

    if (!hasTicket && (await threadMatches({ none: {} }))) {
      await tx.conversationParticipant.deleteMany({ where: { conversationId: currentConversation.conversationId } });
      // DLP: shares of this thread's hidden values go with the thread.
      await revokeGrantsOnRemoval(tx, { kind: 'CONVERSATION_DELETED', conversationId: currentConversation.conversationId });
      await tx.conversation.deleteMany({ where: { conversationId: currentConversation.conversationId } });
    } else {
      await tx.conversation.update({
        where: { conversationId: currentConversation.conversationId },
        data: { replyCount: Math.max(0, currentConversation.replyCount - 1) },
      });
    }

    const channelCopies = await tx.conversation.findMany({
      // Skip copies that carry a ticket — deleting them would throw P2014 (see hasTicket above) — or
      // a message the caller may not delete.
      where: {
        initialMessageId: messageId,
        NOT: { conversationId: currentConversation.conversationId },
        tickets: { none: {} },
        messages: { none: { senderId: { not: actorUserId }, msgType: { not: MessageType.SYSTEM } } },
      },
      select: { conversationId: true },
    });
    for (const channelCopy of channelCopies) {
      await tx.conversationParticipant.deleteMany({ where: { conversationId: channelCopy.conversationId } });
      await revokeGrantsOnRemoval(tx, { kind: 'CONVERSATION_DELETED', conversationId: channelCopy.conversationId });
      await tx.message.deleteMany({ where: { conversationId: channelCopy.conversationId } });
      await tx.conversation.deleteMany({ where: { conversationId: channelCopy.conversationId } });
    }

    return { mutated: true, hardDeleted: true, softDeleted: false };
  });
}
