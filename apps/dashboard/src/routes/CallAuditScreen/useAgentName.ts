import { UNMATCHED_AGENT } from '@xyne/shared';
import { useUsersById } from '@/hooks/useUsers';
import type { AuditCall } from '@/services/clients/callAuditApi';
import { getUserDisplayName } from '@/utils/userDisplayName';

/** Names an agent by id: a user, or UNMATCHED_AGENT. */
export function useAgentName(): (agentId: string) => string {
  const usersById = useUsersById();
  return agentId =>
    agentId === UNMATCHED_AGENT ? 'Unknown agent' : getUserDisplayName(usersById.get(agentId));
}

/** Names the agent of a call. What the provider calls them is all there is to tell unmatched agents apart. */
export function useCallAgentName(): (call: Pick<AuditCall, 'agentId' | 'providerAgent'>) => string {
  const agentName = useAgentName();
  return ({ agentId, providerAgent }) =>
    [agentName(agentId), agentId === UNMATCHED_AGENT && providerAgent].filter(Boolean).join(' ');
}
