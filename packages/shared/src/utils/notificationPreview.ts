import { parseForwardedMessageXml } from '../forwardedMessage.js';
import { decodeFlowJsonAttribute, flowCardLabel } from './flowCardLabel.js';
import { cleanNotificationText, flowMessagePreviewText } from './flowJsonText.js';
import { extractPlainTextFromHtml } from './htmlPlainText.js';
import { parseSlashCommandArtifactMessage } from './slashCommandArtifact.js';

// A message's notification text. In @xyne/shared so the encryption extractor builds it from
// content the backend holds encrypted (compose notificationPreview).

/** Longest preview a notification shows; longer text is cut and gets "...". */
export const NOTIFICATION_PREVIEW_MAX_CHARS = 100;

export function getPlainTextNotificationContent(content: string): string {
  return extractPlainTextFromHtml(content).replace(/\s+/g, ' ').trim();
}

/** A friendly label for slash-command artifacts and flow cards; null for other content. */
function getFlowCardNotificationLabel(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;

  const slashCommandArtifact = parseSlashCommandArtifactMessage(content);
  if (slashCommandArtifact) {
    const label = slashCommandArtifact.definition.badge;
    const body = cleanNotificationText(slashCommandArtifact.body);
    return body ? `${label}: ${body}` : `${label} slash command posted`;
  }

  const flow = decodeFlowJsonAttribute(content);
  return flow ? flowCardLabel(flow) : null;
}

/** The full notification text of a message (not cut). */
export function getNotificationPreviewContent(content: string, msgType: string, hasAttachment: boolean): string {
  let cleanContent = '';

  if (msgType === 'FORWARDED') {
    const forwardedMessage = parseForwardedMessageXml(content);
    if (forwardedMessage) {
      const notePreview = forwardedMessage.optionalText
        ? getPlainTextNotificationContent(forwardedMessage.optionalText)
        : '';
      const forwardedPreview = getPlainTextNotificationContent(forwardedMessage.content);
      const forwardedSummary = forwardedPreview
        ? `Forwarded from ${forwardedMessage.originalSenderName}: ${forwardedPreview}`
        : `Forwarded a message from ${forwardedMessage.originalSenderName}`;

      cleanContent = [notePreview, forwardedSummary].filter(Boolean).join(' ');
    }
  }

  if (!cleanContent) {
    // Flow cards carry no text `content` props: a label instead of the raw FlowJSON
    const flowCardLabel = getFlowCardNotificationLabel(content);
    if (flowCardLabel) {
      cleanContent = flowCardLabel;
    } else {
      cleanContent = flowMessagePreviewText(content) ?? getPlainTextNotificationContent(content);
    }
  }

  if (!cleanContent && hasAttachment) {
    return msgType === 'FORWARDED' ? 'Forwarded an attachment' : 'Sent an attachment';
  }

  return cleanContent;
}

/** `text` cut to the notification length, as notificationService cuts it. */
export function truncateNotificationPreview(text: string): string {
  return text.length > NOTIFICATION_PREVIEW_MAX_CHARS
    ? `${text.substring(0, NOTIFICATION_PREVIEW_MAX_CHARS)}...`
    : text;
}
