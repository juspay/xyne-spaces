/**
 * Google Gmail Transformer
 * Converts a sealed Gmail message (SealedParsedEmail) to platform-agnostic NormalizedData: its texts stay
 * sealed values, its addresses, ids and dates are facts.
 */

import { gmailMessageTextTemplate, type UnreadableString } from '@xyne/spec';
import { BaseTransformer } from '../../core/baseTransformer';
import { NormalizedData, ParseResult } from '../../core/types';
import type { SealedParsedEmail } from './types';
import type { SealedGmailMessage } from '@/services/googleService';
import { composeBatch } from '@/services/encryption/unreadableBuilder';
import { normalizeRfcMessageId, normalizeRfcMessageIds } from '@/utils/emailRfcMessageId';

/**
 * The message's texts, sealed, in one compose call (`gmailMessageText`), with its facts: what the
 * transformer and the attachment pre-fetch take.
 */
export async function readSealedEmail({ message, facts }: SealedGmailMessage, workspaceId: string): Promise<SealedParsedEmail> {
  const parts = facts.hasSubject ? (['body', 'senderName', 'subject', 'ticketTitle'] as const) : (['body', 'senderName'] as const);
  const results = await composeBatch(
    parts.map(part => ({ template: gmailMessageTextTemplate, inputs: { message, part } })),
    { workspaceId },
  );
  const value = (i: number): UnreadableString => {
    const result = results[i];
    if (!result || result.unchanged) throw new Error('compose answered no message part');
    return result.value;
  };
  return {
    messageId: facts.id,
    threadId: facts.threadId,
    body: value(0),
    senderName: value(1),
    subject: facts.hasSubject ? value(2) : null,
    ticketTitle: facts.hasSubject ? value(3) : null,
    from: facts.from,
    to: facts.to,
    cc: facts.cc,
    bcc: facts.bcc,
    replyTo: facts.replyTo,
    date: facts.date,
    rfcMessageId: facts.rfcMessageId,
    inReplyTo: facts.inReplyTo,
    references: facts.references,
    subjectPriority: facts.subjectPriority,
    meetLinks: facts.meetLinks,
    attachmentCount: facts.attachments.length,
  };
}

export class GoogleTransformer extends BaseTransformer<any, NormalizedData> {
  async transform(rawPayload: any): Promise<ParseResult<NormalizedData>> {
    try {
      const email = rawPayload?.parsedEmail as SealedParsedEmail | undefined;
      if (!email?.messageId || !email?.threadId) {
        return { success: false, error: 'Invalid payload: missing parsedEmail data' };
      }

      // Webhook path carries mailbox historyId in pubsubData; refetch path omits it.
      // Postprocessor reads this to advance ExternalSource.lastSyncCursor.
      const historyId = rawPayload?.pubsubData?.historyId;
      const syncCursor = typeof historyId === 'string' && /^\d+$/.test(historyId)
        ? historyId
        : undefined;

      const preDownloadedAttachments = rawPayload?.preDownloadedAttachments as
        NormalizedData['preDownloadedAttachments']
        | undefined;

      const refs = normalizeRfcMessageIds([
        ...email.references,
        ...(email.inReplyTo ? [email.inReplyTo] : []),
      ]);
      const rfcMessageId = normalizeRfcMessageId(email.rfcMessageId ?? undefined);

      const normalized: NormalizedData = {
        externalId: email.messageId,
        externalThreadId: email.threadId,
        ...(email.inReplyTo && { externalParentId: email.inReplyTo }),
        ...(rfcMessageId && { rfcMessageId }),
        ...(refs.length > 0 && { referencedMessageIds: [...new Set(refs)] }),
        author: { name: email.senderName, ...(email.from && { email: email.from }) },
        content: email.body,
        ...(preDownloadedAttachments && preDownloadedAttachments.length > 0 && {
          preDownloadedAttachments,
        }),
        emailData: {
          ...(email.subject && { subject: email.subject }),
          ...(email.ticketTitle && { ticketTitle: email.ticketTitle }),
          subjectPriority: email.subjectPriority,
          to: email.to,
          from: email.from ?? '',
          cc: email.cc,
          bcc: email.bcc,
          replyTo: email.replyTo,
        },
        metadata: {
          eventType: 'email.received',
          timestamp: email.date ? new Date(email.date) : new Date(),
          ...(email.from && { fromEmailAddress: email.from }),
          hasAttachments: email.attachmentCount > 0,
          ...(email.meetLinks.length > 0 && { meetLinks: email.meetLinks }),
          ...(syncCursor && { syncCursor }),
        },
      };

      return { success: true, data: normalized };
    } catch (error) {
      return {
        success: false,
        error: `Parse error: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }
}
