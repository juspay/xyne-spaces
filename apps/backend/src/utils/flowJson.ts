/**
 * FlowJSON text helpers the backend calls on text it can read. The extraction itself is in
 * @xyne/transform (utils/flowText.ts), re-exported here.
 */
import { extractCleanTextFromFlowJson, extractTextFromFlowJson } from '@xyne/transform';

export { cleanNotificationText, extractCleanTextFromFlowJson, extractTextFromFlowJson, flowMessagePreviewText, flowMessageSearchText } from '@xyne/transform';

/** Extracted plaintext for a FlowJSON message; null for non-flow content. */
export function getFlowJsonContentForNotification(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  return extractCleanTextFromFlowJson(content) || null;
}

/** Returns raw FlowJSON text with tokens intact (for mention scanning). */
export function getFlowJsonRawTextForMentions(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  return extractTextFromFlowJson(content) || null;
}

/**
 * Message content rendered as readable plaintext: a FlowJSON payload is decoded
 * to its underlying text, and a plain message is returned unchanged. Null/empty
 * in → null out.
 */
export function toReadableMessageContent(
  content: string | null | undefined,
): string | null {
  if (!content) return null;
  return getFlowJsonContentForNotification(content) ?? content;
}
