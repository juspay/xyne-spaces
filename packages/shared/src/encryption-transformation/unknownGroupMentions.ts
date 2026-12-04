/**
 * Slack-imported messages whose user-group mentions the importer could not resolve: it stored
 * each as a placeholder span (`<span>@unknown group</span>`). The unknown-group backfill finds
 * them by the `unknownGroupMention` fact and replaces them with the composed
 * `unknownGroupMentions` template, so only the encryption service reads the stored text.
 */

/** The placeholder the Slack importer stored for a user-group mention it could not resolve. */
const UNKNOWN_GROUP_PLACEHOLDER = /<span>@unknown group<\/span>/g;

/** A Xyne user group a placeholder resolves to. */
export interface UnknownGroupTarget {
  id: string;
  name: string;
  alias: string | null;
  description: string | null;
}

/** One group to put in place of placeholders: the first `count` still unresolved, in order. */
export interface UnknownGroupReplacement {
  group: UnknownGroupTarget;
  count: number;
}

/** The text holds an unresolved group mention (`@unknown group`). */
export function hasUnknownGroupMention(text: string): boolean {
  return text.includes('@unknown group');
}

function escapeHtml(text: string): string {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, (c) => map[c]);
}

/** A group mention span, as the editor writes one. */
function groupMentionSpan(group: UnknownGroupTarget): string {
  const display = group.alias || group.name;
  const attrs = [
    'data-mention',
    'data-mention-type="group"',
    `data-group-id="${escapeHtml(group.id)}"`,
    `data-group-name="${escapeHtml(group.name)}"`,
  ];
  if (group.description) attrs.push(`data-description="${escapeHtml(group.description)}"`);
  if (group.alias) attrs.push(`data-group-alias="${escapeHtml(group.alias)}"`);
  return `<span ${attrs.join(' ')}>@${escapeHtml(display)}</span>`;
}

/**
 * `html` with its placeholders replaced, group by group in the order given (the order the groups
 * first appear in the original Slack text): each group takes the next `count` placeholders. A
 * group already mentioned in `html` (its `data-group-id`) was resolved at import, so it takes
 * none.
 */
export function replaceUnknownGroupMentions(html: string, replacements: readonly UnknownGroupReplacement[]): string {
  const resolvedGroupIds = new Set([...html.matchAll(/data-group-id="([^"]+)"/g)].map((match) => match[1]));
  let content = html;
  for (const { group, count } of replacements) {
    if (resolvedGroupIds.has(group.id)) continue;
    const span = groupMentionSpan(group);
    let replaced = 0;
    content = content.replace(UNKNOWN_GROUP_PLACEHOLDER, (match) => {
      if (replaced < count) {
        replaced++;
        return span;
      }
      return match;
    });
    resolvedGroupIds.add(group.id);
  }
  return content;
}
