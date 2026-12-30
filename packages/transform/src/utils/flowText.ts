// FlowJSON message text: what a flow message says, for previews and search. A flow message is
// stored as `<div data-flow-json="...escaped JSON...">Flow JSON</div>`; the text is in the attribute.
import { decodeFlowJsonAttribute, flowCardLabel, flowFallbackLabel } from './flowCardLabel.js';

/** Collect text `content` props from a FlowJSON tree. '' for non-flow content. */
export function extractTextFromFlowJson(content: string): string {
  const attrMatch = content.match(/data-flow-json="([^"]+)"/);
  if (!attrMatch) return '';
  try {
    const json = attrMatch[1]
      .replace(/&quot;/g, '"')
      .replace(/&#10;/g, '\n')
      .replace(/&#13;/g, '\r')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    const flow = JSON.parse(json) as { components?: unknown[] };

    const texts: string[] = [];

    function walk(components: unknown[]): void {
      for (const comp of components) {
        if (!comp || typeof comp !== 'object') continue;
        const c = comp as Record<string, unknown>;
        if (c['props'] && typeof c['props'] === 'object') {
          const p = c['props'] as Record<string, unknown>;
          if (typeof p['content'] === 'string' && p['content'].trim()) {
            texts.push(p['content'].trim());
          }
        }
        if (Array.isArray(c['children'])) {
          walk(c['children'] as unknown[]);
        }
      }
    }

    if (Array.isArray(flow.components)) {
      walk(flow.components);
    }
    // A Claw card's sealed text (xyne-claw-shared text-refs.ts) says nothing here.
    return texts.join(' ').replace(/sealed:r_[0-9a-f]{24}/g, '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Strip Flow mrkdwn tokens without exposing internal entity identifiers. */
export function cleanNotificationText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<userid:[^<>]+>/g, '')
    .replace(/<channelid:[^<>]+>/g, '#channel')
    .replace(/<broadcast:channel>/gi, '@channel ')
    .replace(/<broadcast:here>/gi, '@here ')
    .replace(/<broadcast:([^>]+)>/gi, '@$1')
    .replace(/<([^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/\s+/g, ' ').trim();
}

/** Like extractTextFromFlowJson but strips mrkdwn tokens for display. */
export function extractCleanTextFromFlowJson(content: string): string {
  const raw = extractTextFromFlowJson(content);
  return cleanNotificationText(raw);
}

export function flowMessagePreviewText(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  const flow = decodeFlowJsonAttribute(content);
  const label = flow ? flowCardLabel(flow) : null;
  if (label) return label;
  return extractCleanTextFromFlowJson(content) || flowFallbackLabel(flow);
}

export function flowMessageSearchText(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  const flow = decodeFlowJsonAttribute(content);
  const label = flow ? flowCardLabel(flow) : null;
  const body = extractCleanTextFromFlowJson(content);
  return [label, body].filter(Boolean).join(' — ') || flowFallbackLabel(flow);
}
