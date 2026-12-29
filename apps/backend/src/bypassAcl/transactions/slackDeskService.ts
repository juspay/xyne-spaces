import { transaction } from '../base';
import type { DbEmail as Email } from '@/database/db';
import type { UnreadableString } from '@xyne/spec';
import { SlackDeskService } from '@/services/slackDeskService';
import { EmailType, MessageDirection, ExternalEntityType } from '@xyne/shared';


export function sendSlackReplyTx(self: SlackDeskService, initialEmail: Email, hasText: boolean, body: UnreadableString | undefined, senderName: string, conversationId: string, conversation: any, threadTs: any, messageTs: string, userId: string, externalSource: any) {
  return transaction(['Email', 'ExternalMessage'], 'sendSlackReply: the outbound reply email row and its ExternalMessage link must commit together; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const created = await tx.email.create({
      data: {
        type: EmailType.REPLY,
        subject: initialEmail.subject,
        body: hasText && body ? body : '',
        to: [],
        from: senderName,
        cc: [],
        bcc: [],
        conversationId,
        channelId: conversation.channelId,
        workspaceId: conversation.workspaceId,
        externalThreadId: threadTs,
        externalMessageId: messageTs,
        sentByUserId: userId,
      },
    });

    await tx.externalMessage.create({
      data: {
        externalSourceId: externalSource.id,
        externalId: messageTs,
        externalThreadId: threadTs,
        messageId: created.id,
        entityId: created.id,
        workspaceId: conversation.workspaceId,
        direction: MessageDirection.OUTGOING,
        entityType: ExternalEntityType.EMAIL,
      },
    });

    return created;
  });
}
