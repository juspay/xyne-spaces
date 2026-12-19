/**
 * Base contract for mail-provider reply senders. Each adapter that sends
 * outbound email replies (Microsoft Graph, Gmail) extends this. The adapter
 * encapsulates provider quirks (e.g. Graph uses the *latest* thread id, Gmail
 * uses the *initial* one) so callers stay provider-agnostic.
 */

import type { MailAttachmentContent, MailText } from '@/services/email/unreadableMail';

/** A file sent with a mail. Its name and a text content may hold sealed parts (see sealedMail). */
export interface OutgoingAttachment {
  name: MailText;
  contentType: string;
  content: MailAttachmentContent;
  cid?: string;
  isInline?: boolean;
}

export interface MailReplyContext {
  encryptedCredentials: string;
  sourceId: string;
  /** HTML body; may hold sealed parts (a call invite's title). */
  body: MailText;
  /** May be sealed (a stored `emails.subject`, or one composed from it). */
  subject: MailText;
  to: string[];
  cc: string[];
  bcc: string[];
  /** Thread id of the very first email in the conversation. */
  initialExternalThreadId: string;
  /** Thread id of the most recent email in the conversation. */
  latestExternalThreadId: string;
  /** External message id of the most recent email — used as In-Reply-To. */
  latestExternalMessageId: string;
  fromEmailAddress?: string;
  fileAttachments?: OutgoingAttachment[];
}

export interface MailReplyResult {
  threadId: string;
  messageId?: string;
}

export interface NewMailContext {
  encryptedCredentials: string;
  sourceId: string;
  subject: MailText;
  body: MailText;
  to: string[];
  cc: string[];
  bcc: string[];
  fromEmailAddress?: string;
  fileAttachments?: OutgoingAttachment[];
}

export class AttachmentUploadError extends Error {
  readonly failedAttachments: Array<{ name: string; reason: string }>;

  /** `name` is the attachment's plain name, or a generic one when its name is sealed. */
  constructor(failedAttachments: Array<{ name: string; reason: string }>) {
    super(
      `Failed to upload ${failedAttachments.length} attachment(s): ${failedAttachments.map(f => f.name).join(', ')}`,
    );
    this.name = 'AttachmentUploadError';
    this.failedAttachments = failedAttachments;
  }
}

export abstract class BaseMailReplySender {
  abstract sendReply(ctx: MailReplyContext): Promise<MailReplyResult>;
  abstract sendNew(ctx: NewMailContext): Promise<MailReplyResult>;
}
