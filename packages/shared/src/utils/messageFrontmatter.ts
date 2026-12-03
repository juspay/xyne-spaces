/**
 * Rewrites of the YAML frontmatter that bot messages carry (ticket suggestions, Pulse
 * actionables, app actions). Pure functions of the message content, so they can run as compose
 * templates next to the plaintext (message content is sealed: the backend never reads it).
 * Moved from the backend (utils/ticketSuggestionMarkdownGenerator, utils/markPulseItemAsSent,
 * utils/appActionMarkdownUtils) unchanged in behaviour. Each returns the markdown it was given
 * when there is nothing to change, so a compose with `current` comes back `unchanged`.
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import { load as yamlLoad, dump as yamlDump } from 'js-yaml';

/** The frontmatter block at the start of the document, parsed; null when none or invalid YAML. */
export function parseMessageFrontmatter(markdown: string): { data: Record<string, unknown>; end: number } | null {
  const tree = unified().use(remarkParse).use(remarkFrontmatter, ['yaml']).parse(markdown);

  for (const node of tree.children) {
    if (node.type === 'yaml') {
      try {
        const data = yamlLoad(node.value) as Record<string, unknown>;
        return { data, end: node.position?.end.offset || 0 };
      } catch {
        return null;
      }
    }
  }

  return null;
}

export interface TicketCreatedInfo {
  ticketId: string;
  xyneId: string;
  title: string;
  conversationId: string;
  createdBy: string;
  createdAt: string;
}

/**
 * Replace a ticket suggestion with a created ticket in the frontmatter
 * @param markdown - Original markdown content with suggestions in frontmatter
 * @param suggestionId - UUID of the suggestion to replace
 * @param ticketInfo - Information about the created ticket
 * @returns Updated markdown with the suggestion moved to created array
 */
export function replaceTicketSuggestionWithCreated(
  markdown: string,
  suggestionId: string,
  ticketInfo: TicketCreatedInfo,
): string {
  const frontmatter = parseMessageFrontmatter(markdown);
  if (!frontmatter || !frontmatter.data) return markdown;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = frontmatter.data as any;
  const { end } = frontmatter;

  // Remove suggestion from suggestions array
  const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updatedSuggestions = suggestions.filter((s: any) => s.suggestionId !== suggestionId);

  // Add to created array
  const created = Array.isArray(data.created) ? data.created : [];
  const updatedCreated = [
    ...created,
    {
      ticketId: ticketInfo.ticketId,
      xyneId: ticketInfo.xyneId,
      title: ticketInfo.title,
      conversationId: ticketInfo.conversationId,
      createdBy: ticketInfo.createdBy,
      createdAt: ticketInfo.createdAt,
    },
  ];

  // Reconstruct YAML frontmatter
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updatedData: any = { ...data };
  if (updatedSuggestions.length > 0) {
    updatedData.suggestions = updatedSuggestions;
  } else {
    delete updatedData.suggestions;
  }
  if (updatedCreated.length > 0) {
    updatedData.created = updatedCreated;
  }

  const newFrontmatter = '---\n' + yamlDump(updatedData) + '---\n';
  return newFrontmatter + markdown.substring(end);
}

/**
 * Rewrite a Pulse actionables message's YAML frontmatter to move `itemId`
 * from the `pulseItems` array into the `pulseSent` array.
 */
export function markPulseItemAsSent(markdown: string, itemId: string, sentAt: string): string {
  const frontmatter = parseMessageFrontmatter(markdown);
  if (!frontmatter?.data) return markdown;

  const { data, end } = frontmatter;
  const dataObj = data as Record<string, unknown>;

  const rawItems = Array.isArray(dataObj['pulseItems']) ? [...dataObj['pulseItems']] : [];
  const rawSent = Array.isArray(dataObj['pulseSent']) ? [...dataObj['pulseSent']] : [];

  const sentItem = rawItems.find((i: unknown) => (i as Record<string, unknown>)['itemId'] === itemId);
  if (!sentItem) return markdown; // already moved or not found

  const updatedItems = rawItems.filter((i: unknown) => (i as Record<string, unknown>)['itemId'] !== itemId);
  const sentRecord = { ...(sentItem as Record<string, unknown>), sentAt };
  const updatedSent = [...rawSent, sentRecord];

  const updatedData: Record<string, unknown> = { ...dataObj };
  if (updatedItems.length > 0) {
    updatedData['pulseItems'] = updatedItems;
  } else {
    delete updatedData['pulseItems'];
  }
  updatedData['pulseSent'] = updatedSent;

  const newFrontmatter = '---\n' + yamlDump(updatedData) + '---\n';
  return newFrontmatter + markdown.substring(end);
}

export interface PulseMerchantUpdate {
  name: string;
  orgId: string;
  merchantId: string | null;
  productId: string | null;
}

/**
 * Rewrite a Pulse actionables message's YAML frontmatter to update a
 * merchant entry (e.g. when the user corrects the auto-detected merchant).
 *
 * @param markdown  - Full message content (frontmatter + body)
 * @param localMerchantId - The `id` field inside the merchants array (e.g. "m1")
 * @param update    - New merchant details to apply
 * @returns Updated markdown string, or original if merchant not found
 */
export function updatePulseMerchant(markdown: string, localMerchantId: string, update: PulseMerchantUpdate): string {
  const frontmatter = parseMessageFrontmatter(markdown);
  if (!frontmatter?.data) return markdown;

  const { data, end } = frontmatter;
  const dataObj = data as Record<string, unknown>;

  const rawMerchants: Record<string, unknown>[] = Array.isArray(dataObj['merchants'])
    ? [...(dataObj['merchants'] as unknown[]).map(m => ({ ...(m as Record<string, unknown>) }))]
    : [];

  const idx = rawMerchants.findIndex(m => (m as Record<string, unknown>)['id'] === localMerchantId);
  if (idx === -1) return markdown; // merchant not found

  rawMerchants[idx] = {
    ...rawMerchants[idx],
    name: update.name,
    orgId: update.orgId,
    merchantId: update.merchantId,
    productId: update.productId,
  };

  const updatedData: Record<string, unknown> = { ...dataObj, merchants: rawMerchants };

  const newFrontmatter = '---\n' + yamlDump(updatedData) + '---\n';
  return newFrontmatter + markdown.substring(end);
}

/**
 * Move an app action from appActions[] to actioned[] in message frontmatter: the clicked one is
 * marked, the others dismissed. Unchanged when there is no frontmatter, the action is not found,
 * or it is reusable (reusable actions stay active after a click).
 */
export function markAppActionActioned(markdown: string, actionId: string, actionedAt: string): string {
  const frontmatter = parseMessageFrontmatter(markdown);
  if (!frontmatter) return markdown;

  const { data, end } = frontmatter;
  const appActions = Array.isArray(data['appActions']) ? (data['appActions'] as Record<string, unknown>[]) : [];
  const actioned = Array.isArray(data['actioned']) ? (data['actioned'] as Record<string, unknown>[]) : [];

  const clickedAction = appActions.find(a => a['actionId'] === actionId);
  if (!clickedAction) return markdown;
  if (clickedAction['reusable'] === true) return markdown;

  for (const action of appActions) {
    actioned.push({
      actionId: action['actionId'],
      label: action['label'] ?? '',
      color: action['actionId'] === actionId ? (action['color'] ?? '#6b7280') : '#6b7280',
      actionedAt,
    });
  }

  // Rebuild frontmatter — no more active actions
  const updatedData: Record<string, unknown> = { ...data };
  delete updatedData['appActions'];
  updatedData['actioned'] = actioned;

  const newFrontmatter = '---\n' + yamlDump(updatedData) + '---\n';
  return newFrontmatter + markdown.substring(end);
}
