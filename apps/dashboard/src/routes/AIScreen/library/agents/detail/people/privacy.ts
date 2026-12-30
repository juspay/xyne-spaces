import type { QueryClient } from '@tanstack/react-query';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { saveAgentConfig } from '../saveAgentConfig';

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
 * runs: an "Undo" is pressed after an earlier save.
 */
export async function saveWhitelist(
  queryClient: QueryClient,
  slug: string,
  next: string[] | null,
): Promise<void> {
  const agent = queryClient.getQueryData<Agent>(clawAgentDetailKey(slug));
  if (!agent) return;
  const { privacy: _drop, ...rest } = agent.config;
  const config = next ? { ...rest, privacy: { mode: 'whitelist', whitelist: next } } : rest;
  await saveAgentConfig(queryClient, agent, config);
}
