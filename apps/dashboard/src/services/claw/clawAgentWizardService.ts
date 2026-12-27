import { clawRequest, openClawTexts } from './clawRequest';
import { sealedClawCreate } from './clawDevice';
import type { Agent } from './clawAuthAgentTypes';
import type { KbSelection } from './clawKnowledgeBaseTypes';

// Agent mutations used by the create wizard. The read-only list lives in
// clawAuthAgentsService; these are the write paths (create / configure) plus
// the name-availability check.

/** Debounced availability check for a proposed name + slug. */
export async function checkAgentName(
  name: string,
  slug: string,
): Promise<{ slugAvailable: boolean; nameAvailable: boolean }> {
  const data = await clawRequest<{
    success: boolean;
    data: { slugAvailable: boolean; nameAvailable: boolean };
  }>(`/api/v1/agents/check-name?name=${encodeURIComponent(name)}&slug=${encodeURIComponent(slug)}`);
  return data.data;
}

export interface CreateAgentPayload {
  slug: string;
  name: string;
  description?: string;
  systemPrompt: string;
  color?: string;
  ownerUserId?: string;
  kbScope?: 'COLLECTIONS' | 'USER';
  knowledgeBase?: KbSelection[];
}

/** Create the agent (identity + persona + KB scope/grants). */
export async function createAgent(payload: CreateAgentPayload): Promise<Agent> {
  const data = await clawRequest<{ success: boolean; data: Agent }>('/api/v1/agents', {
    method: 'POST',
    body: JSON.stringify(await sealedClawCreate(payload, { systemPrompt: ['agent-prompt', {}] })),
  });
  return openClawTexts(data.data, 'agent');
}
