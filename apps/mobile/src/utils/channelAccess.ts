/**
 * The channels last seen for one account in one workspace, and the lost ones not checked yet: the
 * app can close before the server has said whether they can still be read.
 */
export type SeenChannels = { scope: string; ids: string[]; unchecked?: string[] };

export const channelAccessScope = (workspaceId: string, userId: string): string =>
  `${workspaceId}:${userId}`;

/**
 * The channels seen before that are missing now (left, removed or deleted). Null when nothing was
 * noted yet for this account and workspace, so earlier losses can't be ruled out.
 */
export const listLostChannels = (
  seen: SeenChannels | null,
  scope: string,
  ids: readonly string[],
): string[] | null => {
  if (!seen || seen.scope !== scope || !Array.isArray(seen.ids)) return null;
  const current = new Set(ids);
  return seen.ids.filter(id => !current.has(id));
};

/** The list to keep, or null when it is the one already kept. */
export const nextSeenChannels = (
  seen: SeenChannels | null,
  scope: string,
  ids: readonly string[],
  unchecked: string[] = [],
): SeenChannels | null => {
  const sorted = [...new Set(ids)].sort();
  if (
    seen?.scope === scope &&
    Array.isArray(seen.ids) &&
    seen.ids.length === sorted.length &&
    seen.ids.every((id, index) => id === sorted[index])
  ) {
    return null;
  }
  return { scope, ids: sorted, ...(unchecked.length > 0 && { unchecked }) };
};
