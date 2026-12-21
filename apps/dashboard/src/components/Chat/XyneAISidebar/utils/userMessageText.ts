import type { Message } from './XyneAITypes';

/** A reference marker as stored text holds it: `⟦ref:r_…⟧`. */
const MARKER = /⟦ref:r_[0-9a-f]{24}⟧/;

/** Shown in place of a user message that did not reach Claw. */
export const MESSAGE_NOT_SENT = 'Message not sent';
/** Shown in place of a user message this browser could not open. */
export const MESSAGE_NOT_OPENED = 'Encrypted message';

/**
 * Why a stored user message has no text to show, from the row as history returns it (its
 * markers opened where this browser could):
 *   'unopened'  its text is still a marker;
 *   'not-sent'  it is empty, has no attachments, and every reply to it failed: the turn never
 *               started, so its text was never stored.
 */
export function storedUserTextState(row: {
  content: string;
  hasAttachments: boolean;
  /** The status of each reply to this message. */
  replyStatuses: readonly string[];
}): NonNullable<Message['userText']> | undefined {
  if (MARKER.test(row.content)) return 'unopened';
  if (row.content.trim() || row.hasAttachments) return undefined;
  return row.replyStatuses.length > 0 && row.replyStatuses.every(s => s === 'failed')
    ? 'not-sent'
    : undefined;
}

/** What a user message without text shows in its place; none for a message with its text. */
export function userTextPlaceholder(message: Pick<Message, 'userText'>): string | undefined {
  if (message.userText === 'not-sent') return MESSAGE_NOT_SENT;
  if (message.userText === 'unopened') return MESSAGE_NOT_OPENED;
  return undefined;
}

/** Whether a user message's text can be sent again (regenerate) as it is. */
export function canResendUserText(message: Pick<Message, 'userText'> | undefined): boolean {
  return message !== undefined && message.userText === undefined;
}

/** Whether a user message can be edited: not one whose text this browser could not open. */
export function canEditUserText(message: Pick<Message, 'userText'>): boolean {
  return message.userText !== 'unopened';
}
