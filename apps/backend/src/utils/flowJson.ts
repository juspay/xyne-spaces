import {
  cleanNotificationText,
  decodeFlowJsonAttribute,
  extractCleanTextFromFlowJson,
  extractTextFromFlowJson,
  flowCardLabel,
  flowFallbackLabel,
  flowMessagePreviewText,
} from '@xyne/shared';

// The text helpers live in @xyne/shared so the encryption extractor builds notification previews the same way.
export { cleanNotificationText, extractCleanTextFromFlowJson, extractTextFromFlowJson, flowMessagePreviewText };

/**
 * Shared FlowJSON text extraction helpers.
 *
 * FlowJSON is stored as `<div data-flow-json="...escaped JSON...">Flow JSON</div>`
 * — the real text lives in the escaped attribute. Kept in `utils` (not in the
 * zero messages handler) so the automation trigger can use it without an import
 * cycle (messages-handler imports the trigger).
 */

/** Extracted plaintext for a FlowJSON message; null for non-flow content. */
export function getFlowJsonContentForNotification(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  return extractCleanTextFromFlowJson(content) || null;
}

export function flowMessageSearchText(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  const flow = decodeFlowJsonAttribute(content);
  const label = flow ? flowCardLabel(flow) : null;
  const body = extractCleanTextFromFlowJson(content);
  return [label, body].filter(Boolean).join(' — ') || flowFallbackLabel(flow);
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
