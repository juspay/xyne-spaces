import { transaction } from '../base';
import { CallWhiteboardRepository, SaveCallWhiteboardAttachmentInput } from '@/database/repositories/callWhiteboardRepository';
import { AttachmentEntityType, MessageType, repliesMdAddReplierTemplate } from '@xyne/shared';
import { unwrapForWrite } from '@/zero/unreadableTransaction';
import { composeSafe } from '@/services/encryption/compose';
import { seal, storedInputs } from '@/services/encryption/mdCompose';
import { advisoryXactLock } from '@/bypassAcl/lockServices';
import { escapeHtml } from '@/utils/htmlEscape';


export function saveCallWhiteboardAttachmentTx(self: CallWhiteboardRepository, lockKey: string, data: SaveCallWhiteboardAttachmentInput) {
  return transaction(['Conversation', 'ConversationParticipant', 'Message', 'MessageAttachment', 'User'], 'saveCallWhiteboardAttachment: whiteboard message, attachment and conversation counters must commit atomically; tx is not ACL-wrapped', self.db,
    async tx => {
      await advisoryXactLock(tx, ['MessageAttachment'],
        'call whiteboard: serialize get-or-create of the whiteboard attachment for a call page',
        lockKey);

      const existing = await tx.messageAttachment.findFirst({
        where: {
          AND: [
            { metadata: { path: ['callId'], equals: data.callId } },
            ...(data.pageId ? [{ metadata: { path: ['pageId'], equals: data.pageId } }] : []),
            { metadata: { path: ['type'], equals: 'whiteboard' } },
            { entityType: AttachmentEntityType.CHAT },
            { isDeleted: false },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });

      if (existing) {
        return {
          attachment: existing,
          alreadyExists: true,
          whiteboardMessageId: existing.entityId,
        };
      }

      const uploader = await tx.user.findUnique({
        where: { id: data.savedByUserId },
        select: { displayName: true, name: true, email: true },
      });
      const savedByName = uploader?.displayName || uploader?.name || uploader?.email || 'A call participant';

      const now = new Date();
      const whiteboardMessage = await tx.message.create({
        data: {
          conversationId: data.conversationId,
          workspaceId: data.workspaceId,
          senderId: data.botUserId,
          // Resolve the display name from the authenticated caller's user ID on the server.
          // No caller-controlled name is accepted by the endpoint or repository contract.
          content: `Saved by ${escapeHtml(savedByName)}`,
          msgType: MessageType.BOT,
          hasAttachment: true,
          showInChannel: false,
          metadata: {
            callId: data.callId,
            type: 'whiteboard',
            messageSubtype: 'call_whiteboard',
            callMessageId: data.callMessageId,
            savedByUserId: data.savedByUserId,
            savedByName,
            ...(data.pageId && { pageId: data.pageId }),
            ...(data.pageLabel && { pageLabel: data.pageLabel }),
            ...(data.pageOrder !== undefined && { pageOrder: data.pageOrder }),
          },
        },
      });

      const attachment = await tx.messageAttachment.create({
        data: {
          entityId: whiteboardMessage.messageId,
          entityType: AttachmentEntityType.CHAT,
          workspaceId: data.workspaceId,
          originalFilename: data.originalFilename,
          size: data.size,
          mimetype: 'image/png',
          url: data.url,
          ...(data.width !== undefined && { width: data.width }),
          ...(data.height !== undefined && { height: data.height }),
          uploadedByUserId: data.savedByUserId,
          createdBy: data.savedByUserId,
          storageProvider: data.storageProvider,
          conversationId: data.conversationId,
          metadata: {
            callId: data.callId,
            type: 'whiteboard',
            callMessageId: data.callMessageId,
            messageId: whiteboardMessage.messageId,
            savedByUserId: data.savedByUserId,
            savedByName,
            ...(data.pageId && { pageId: data.pageId }),
            ...(data.pageLabel && { pageLabel: data.pageLabel }),
            ...(data.pageOrder !== undefined && { pageOrder: data.pageOrder }),
            ...(data.width !== undefined && { width: data.width }),
            ...(data.height !== undefined && { height: data.height }),
          },
        },
      });

      const conversation = await tx.conversation.findUnique({
        where: { conversationId: data.conversationId },
        select: { replies_md: true },
      });
      // replies_md is unreadable: the encryption service adds the replier (repliesMdAddReplier).
      const repliesMd = conversation?.replies_md ?? null;
      const replies = await composeSafe(
        {
          template: repliesMdAddReplierTemplate,
          inputs: storedInputs(repliesMdAddReplierTemplate, { repliesMd, replierId: data.botUserId }),
          current: seal(repliesMd),
        },
        { workspaceId: data.workspaceId },
      );

      await tx.conversation.update({
        where: { conversationId: data.conversationId },
        data: {
          replyCount: { increment: 1 },
          lastActivityAt: now,
          ...(!replies.unchanged && { replies_md: (unwrapForWrite('conversations', { replies_md: replies.value }) as { replies_md: string }).replies_md }),
        },
      });

      await tx.conversationParticipant.updateMany({
        where: { conversationId: data.conversationId },
        data: { lastReplyAt: now },
      });

      return {
        attachment,
        alreadyExists: false,
        whiteboardMessageId: whiteboardMessage.messageId,
      };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}
