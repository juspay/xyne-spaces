import { askClawModel } from './clawDevice';
import { clawRequest } from './clawRequest';
import type { AvailableTools, ToolSuggestion } from './clawToolsTypes';

/** The full tool catalog (subagents, MCP tools, write tools, custom groups). */
export async function getAvailableTools(): Promise<AvailableTools> {
  const data = await clawRequest<{ success: boolean; data: AvailableTools }>(
    '/api/v1/tools/available',
  );
  return data.data;
}

/**
 * AI-suggested starter toolkit from the agent's persona / description. `approve: false` when no
 * click asked for it: an unapproved browser then gets an error, not a passkey prompt.
 */
export async function suggestTools(payload: {
  systemPrompt?: string | undefined;
  description?: string | undefined;
  approve?: boolean;
}): Promise<ToolSuggestion> {
  const intent = payload.systemPrompt?.trim() || payload.description?.trim() || '';
  return (await askClawModel('suggest-tools', { intent }, payload.approve)) as ToolSuggestion;
}
