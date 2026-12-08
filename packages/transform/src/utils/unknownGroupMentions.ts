/**
 * "@unknown group" mentions in imported Slack message HTML: an import that could not resolve a
 * Slack user group (`<!subteam^…>`) wrote `<span>@unknown group</span>`. These rewrite such spans
 * into proper group mention spans once the groups are known. Moved here from the backend's
 * unknownGroupBackfillController (behaviour unchanged) so a compose template can run them next
 * to the plaintext.
 */

/** The marker text an unresolved group mention leaves in the stored HTML. */
export const UNKNOWN_GROUP_MARKER = '@unknown group';

/** A resolved group, with how many times the original Slack text mentions it. */
export interface UnknownGroupResolution {
  id: string;
  name: string;
  alias?: string | null;
  description?: string | null;
  /** Mentions of this group in the original Slack text (duplicates replace that many spans). */
  count: number;
}

function escapeHtml(text: string): string {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, (c) => map[c]);
}

export function buildGroupMentionSpan(group: { id: string; name: string; alias?: string | null; description?: string | null }): string {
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
 * Replace `<span>@unknown group</span>` instances in storedHtml with proper group spans.
 *
 * Groups whose Xyne ID already appears as data-group-id in the stored HTML were resolved
 * correctly. The remaining ones (`groups`, in order of first appearance in the original Slack
 * text) map one-to-one to the @unknown group spans and are replaced in that order.
 */
export function replaceUnknownGroupMentions(storedHtml: string, groups: readonly UnknownGroupResolution[]): string {
  // Which Xyne group IDs are already correctly resolved in the stored HTML
  const resolvedXyneIds = new Set([...storedHtml.matchAll(/data-group-id="([^"]+)"/g)].map((m) => m[1]));

  let content = storedHtml;
  for (const group of groups) {
    if (resolvedXyneIds.has(group.id)) continue;

    const count = group.count;
    const replacement = buildGroupMentionSpan(group);
    let replaced = 0;
    content = content.replace(/<span>@unknown group<\/span>/g, (match) => {
      if (replaced < count) {
        replaced++;
        return replacement;
      }
      return match;
    });
    resolvedXyneIds.add(group.id);
  }

  return content;
}
