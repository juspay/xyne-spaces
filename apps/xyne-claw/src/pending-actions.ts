/**
 * A run's approval cards, each once: by signature, else by content. A card the data plane sealed
 * has no readable title or kind, so only its signature tells two apart.
 */
export function dedupePendingActions(actions: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  return actions.filter((action) => {
    const signature = typeof action?.["signature"] === "string" ? action["signature"] : "";
    const key = signature ? `sig:${signature}` : `raw:${JSON.stringify(action)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
