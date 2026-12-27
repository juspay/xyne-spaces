import type { QueryClient } from '@tanstack/react-query';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { updateClawAgent } from '@/services/claw/clawAuthAgentsService';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';

/**
 * Saves `config` as `agent`'s. Shown at once, and taken back when the save fails, unless a newer
 * agent came meanwhile.
 */
export async function saveAgentConfig(
  queryClient: QueryClient,
  agent: Agent,
  config: Record<string, unknown>,
): Promise<void> {
  const key = clawAgentDetailKey(agent.slug);
  // The cache keeps a copy of its own: this is the one to compare with.
  const shown = queryClient.setQueryData<Agent>(key, { ...agent, config });
  try {
    queryClient.setQueryData(key, await updateClawAgent(agent.slug, { config }));
  } catch (err) {
    if (queryClient.getQueryData(key) === shown) queryClient.setQueryData(key, agent);
    throw err;
  }
}
