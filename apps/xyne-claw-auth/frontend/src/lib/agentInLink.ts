/** The agent a link's `?agent=` names; null when it names none, or a step up or down an address (`.`, `..`). */
export const agentInLink = (params: URLSearchParams): string | null => {
  const handle = params.get("agent")?.trim();
  return handle && handle !== "." && handle !== ".." ? handle : null;
};
