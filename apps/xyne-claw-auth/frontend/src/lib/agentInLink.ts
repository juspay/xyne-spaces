/** The agent a link's `?agent=` names; null for anything that isn't an agent's handle. */
export const agentInLink = (params: URLSearchParams): string | null => /^[\w-]+$/.exec(params.get("agent") ?? "")?.[0] ?? null;
