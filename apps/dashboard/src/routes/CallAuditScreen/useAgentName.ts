import { UNMATCHED_AGENT } from '@xyne/shared';
import { useUsersById } from '@/hooks/useUsers';
import { getUserDisplayName } from '@/utils/userDisplayName';

/** Names an agent by id: a user, or UNMATCHED_AGENT. */
export function useAgentName(): (agentId: string) => string {
  const usersById = useUsersById();
  return agentId =>
    agentId === UNMATCHED_AGENT ? 'Unknown agent' : getUserDisplayName(usersById.get(agentId));
}
