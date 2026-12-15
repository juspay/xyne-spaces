// A message as its notification shows it, and as its keywords are matched: built from the
// message's text, so it runs only where that text is readable (the compose templates
// `notificationPreview` and `keywordMatches`).
import { decodeFlowJsonAttribute, flowCardLabel } from './flowCardLabel.js';
import { cleanNotificationText, flowMessagePreviewText, flowMessageSearchText } from './flowText.js';
import { parseForwardedMessageXml } from './forwardedMessage.js';
import { matchKeywordsForUsers } from './keywordMatch.js';
import { stripHtmlText } from './llmPromptText.js';
import { parseSlashCommandArtifactMessage } from './slashCommandArtifact.js';

/** The most characters of a message a notification shows; a longer preview ends in `...`. */
export const NOTIFICATION_PREVIEW_MAX_CHARS = 100;

/** An image as its alt text (a custom emoji's name), so it is not lost with the tag. */
function imagesAsAltText(html: string): string {
  return html.replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/gi, ' $1 ');
}

function plainText(html: string): string {
  return stripHtmlText(imagesAsAltText(html));
}

/** A slash-command artifact or a flow card by its label; null for any other content. */
function flowCardPreview(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  const artifact = parseSlashCommandArtifactMessage(content);
  if (artifact) {
    const body = cleanNotificationText(artifact.body);
    return body ? `${artifact.definition.badge}: ${body}` : `${artifact.definition.badge} slash command posted`;
  }
  const flow = decodeFlowJsonAttribute(content);
  return flow ? flowCardLabel(flow) : null;
}

function forwardedPreview(content: string): string {
  const forwarded = parseForwardedMessageXml(content);
  if (!forwarded) return '';
  const note = forwarded.optionalText ? plainText(forwarded.optionalText) : '';
  const original = plainText(forwarded.content);
  const summary = original
    ? `Forwarded from ${forwarded.originalSenderName}: ${original}`
    : `Forwarded a message from ${forwarded.originalSenderName}`;
  return [note, summary].filter(Boolean).join(' ');
}

/**
 * The text a notification shows for a message: a forward by its note and original, a flow card by
 * its label, anything else as plain text; cut to NOTIFICATION_PREVIEW_MAX_CHARS. Empty when the
 * message has no text and no attachment.
 */
export function buildNotificationPreview(input: { content: string; msgType: string; hasAttachment: boolean }): string {
  const { content, msgType, hasAttachment } = input;
  let preview = msgType === 'FORWARDED' ? forwardedPreview(content) : '';
  if (!preview) preview = flowCardPreview(content) ?? flowMessagePreviewText(content) ?? plainText(content);
  if (!preview && hasAttachment) return msgType === 'FORWARDED' ? 'Forwarded an attachment' : 'Sent an attachment';
  return preview.length > NOTIFICATION_PREVIEW_MAX_CHARS ? `${preview.substring(0, NOTIFICATION_PREVIEW_MAX_CHARS)}...` : preview;
}

/** Which of each user's keywords a message contains: `{ <userId>: [<keyword>] }`, users with no match left out. */
export function buildKeywordMatches(input: { content: string; keywordsByUser: Record<string, readonly string[]> }): Record<string, string[]> {
  const text = flowMessageSearchText(input.content) ?? plainText(input.content);
  return Object.fromEntries(matchKeywordsForUsers(text, new Map(Object.entries(input.keywordsByUser))));
}
