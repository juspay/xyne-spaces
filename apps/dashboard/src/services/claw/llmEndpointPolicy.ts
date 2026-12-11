import { useQuery } from '@tanstack/react-query';
import { clawApiRequest } from './clawRequest';

/** Whether the signed-in user's org lets credentials point at a custom LLM base URL. */
export interface LlmEndpointPolicy {
  readonly customEndpoints: boolean;
  /** Who turned custom endpoints off: this Xyne deployment, or the user's org. */
  readonly offBy: 'deployment' | 'org' | null;
  /** Providers this deployment allows; empty means all. */
  readonly providers: readonly string[];
}

export function getLlmEndpointPolicy(): Promise<LlmEndpointPolicy> {
  return clawApiRequest<LlmEndpointPolicy>('/settings/llm-endpoint-policy');
}

export function useLlmEndpointPolicy(enabled = true): LlmEndpointPolicy | undefined {
  const { data } = useQuery({
    queryKey: ['claw', 'llm-endpoint-policy'],
    queryFn: getLlmEndpointPolicy,
    enabled,
    staleTime: 60_000,
  });
  return data;
}

/** The line shown under a disabled Base URL field, or undefined when custom endpoints are allowed. */
export function customEndpointsOffNote(policy: LlmEndpointPolicy | undefined): string | undefined {
  if (!policy || policy.customEndpoints) return undefined;
  return policy.offBy === 'deployment'
    ? 'Custom LLM endpoints are turned off on this Xyne deployment. Keys go only to the provider’s own endpoint.'
    : 'Your org has turned off custom LLM endpoints. Keys go only to the provider’s own endpoint.';
}
