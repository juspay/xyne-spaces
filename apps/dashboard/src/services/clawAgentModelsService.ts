/**
 * Service for fetching the models an agent can run on.
 *
 * The list is scoped to the AGENT's shared LiteLLM credential (claw-auth reads
 * it off that key's own /v1/models), so the picker can only ever offer models
 * the run will actually accept. Agents with no litellm credential return an
 * empty list — the picker hides rather than offering choices that would be
 * ignored.
 */
import { apiInstance } from './clients/apiClient';

export interface ClawAgentModel {
  id: string;
  /** People-facing name ("Sonnet 4.5"), from claw-auth's model catalog. */
  name: string;
  /** What the model is good for, when claw-auth's catalog knows. */
  description?: string;
  provider?: 'local-harness';
  harness?: string;
  deviceName?: string;
  recommended?: boolean;
  /** The local CLI's own model id; absent on the entry that runs the CLI's default. */
  harnessModel?: string;
  /** An older model the CLI still accepts. */
  legacy?: boolean;
}

export interface ClawAgentModelsResult {
  models: ClawAgentModel[];
  /** The agent's configured model, used to label the "Default" row. */
  defaultModel: string | null;
  /** `defaultModel`'s people-facing name. */
  defaultModelName: string | null;
  /** Which providerOverride.provider a pick from this list must be sent with:
   *  "litellm" = the agent's shared credential, "spaces" = the keyless
   *  platform provider (the workspace's synced allowed-model list). */
  pinProvider: 'litellm' | 'spaces';
  recommendedId: string | null;
}

export async function fetchClawAgentModels(agentSlug: string): Promise<ClawAgentModelsResult> {
  const response = await apiInstance.get<{
    success: boolean;
    data: ClawAgentModel[];
    defaultModel: string | null;
    defaultModelName?: string | null;
    pinProvider?: 'litellm' | 'spaces';
    recommendedId?: string | null;
  }>(`/xyne-ai/agents/${encodeURIComponent(agentSlug)}/models`);
  const result = response.data;
  if (!result.success) {
    throw new Error('Failed to fetch models');
  }
  return {
    models: result.data ?? [],
    defaultModel: result.defaultModel ?? null,
    defaultModelName: result.defaultModelName ?? null,
    pinProvider: result.pinProvider ?? 'litellm',
    recommendedId: result.recommendedId ?? null,
  };
}

const WARM_INTERVAL_MS = 5 * 60 * 1000;
const lastWarmedAt = new Map<string, number>();

export function warmClawAgent(agentSlug: string): void {
  const now = Date.now();
  if (now - (lastWarmedAt.get(agentSlug) ?? 0) < WARM_INTERVAL_MS) return;
  lastWarmedAt.set(agentSlug, now);
  apiInstance.post(`/xyne-ai/agents/${encodeURIComponent(agentSlug)}/warm`).catch(() => {
    lastWarmedAt.delete(agentSlug);
  });
}
