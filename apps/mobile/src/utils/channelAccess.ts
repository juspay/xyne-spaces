/** The channels last seen for one account in one workspace. */
export type SeenChannels = { scope: string; ids: string[] };

export const channelAccessScope = (workspaceId: string, userId: string): string =>
  `${workspaceId}:${userId}`;

/**
 * Whether saved channel pictures must go: a channel seen before is missing now (left, removed or
 * deleted), or nothing was noted yet for this account and workspace, so earlier losses can't be
 * ruled out. A stale list can only make this true too often, which costs a download, never a miss.
 */
export const hasLostChannels = (
  seen: SeenChannels | null,
  scope: string,
  ids: readonly string[],
): boolean => {
  if (!seen || seen.scope !== scope || !Array.isArray(seen.ids)) return true;
  const current = new Set(ids);
  return seen.ids.some(id => !current.has(id));
};

/** The list to keep, or null when it is the one already kept. */
export const nextSeenChannels = (
  seen: SeenChannels | null,
  scope: string,
  ids: readonly string[],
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
  return { scope, ids: sorted };
};
