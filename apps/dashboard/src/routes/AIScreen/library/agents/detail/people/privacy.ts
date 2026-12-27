import type { QueryClient } from '@tanstack/react-query';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { updateClawAgent } from '@/services/claw/clawAuthAgentsService';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';

/** The people who may use the agent, or null: everyone who can see it. */
export function readWhitelist(config: Record<string, unknown>): string[] | null {
  const raw = config['privacy'] as { mode?: unknown; whitelist?: unknown } | undefined;
  if (raw?.mode !== 'whitelist') return null;
  return Array.isArray(raw.whitelist)
    ? raw.whitelist.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
}

/**
 * Saves who may use agent `slug` (null: everyone), on the agent as the query cache has it when this
 * runs: an "Undo" is pressed after an earlier save. Shown at once, and taken back when the save fails,
 * unless a newer agent came meanwhile.
 */
export async function saveWhitelist(
  queryClient: QueryClient,
  slug: string,
  next: string[] | null,
): Promise<void> {
  const key = clawAgentDetailKey(slug);
  const agent = queryClient.getQueryData<Agent>(key);
  if (!agent) return;
  const { privacy: _drop, ...rest } = agent.config;
  const config = next ? { ...rest, privacy: { mode: 'whitelist', whitelist: next } } : rest;
  // The cache keeps a copy of its own: this is the one to compare with.
  const shown = queryClient.setQueryData<Agent>(key, { ...agent, config });
  try {
    queryClient.setQueryData(key, await updateClawAgent(slug, { config }));
  } catch (err) {
    if (queryClient.getQueryData(key) === shown) queryClient.setQueryData(key, agent);
    throw err;
  }
}
