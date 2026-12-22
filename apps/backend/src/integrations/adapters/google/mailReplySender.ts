import { GoogleService } from '@/services/googleService';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import {
  BaseMailReplySender,
  MailReplyContext,
  MailReplyResult,
  NewMailContext,
} from '../../core/baseMailReplySender';

/** The mailbox's row: its tokens are its sealed columns. */
async function mailboxRow(sourceId: string) {
  const source = await new ExternalSourceRepository().findById(sourceId);
  if (!source) throw new Error(`External source ${sourceId} not found`);
  return source;
}

/**
 * Gmail reply sender. Uses the *initial* thread id — Gmail's `users.messages.send`
 * threads correctly when given the first message's thread id (not the latest).
 */
export class GoogleMailReplySender extends BaseMailReplySender {
  async sendReply(ctx: MailReplyContext): Promise<MailReplyResult> {
    const sender = GoogleService.createEmailSender(await mailboxRow(ctx.sourceId));
    return sender.replyToConversation({
      content: ctx.body,
      subject: ctx.subject,
      to: ctx.to,
      cc: ctx.cc,
      bcc: ctx.bcc,
      threadId: ctx.initialExternalThreadId,
      latestExternalMessageId: ctx.latestExternalMessageId,
      ...(ctx.fromEmailAddress && { fromEmailAddress: ctx.fromEmailAddress }),
      ...(ctx.fileAttachments?.length && { attachments: ctx.fileAttachments }),
    });
  }

  async sendNew(ctx: NewMailContext): Promise<MailReplyResult> {
    const sender = GoogleService.createEmailSender(await mailboxRow(ctx.sourceId));
    const { messageId, threadId } = await sender.sendNewEmail({
      subject: ctx.subject,
      content: ctx.body,
      to: ctx.to,
      cc: ctx.cc,
      bcc: ctx.bcc,
      ...(ctx.fromEmailAddress && { fromEmailAddress: ctx.fromEmailAddress }),
      ...(ctx.fileAttachments?.length && { attachments: ctx.fileAttachments }),
    });
    return { messageId, threadId };
  }
}
