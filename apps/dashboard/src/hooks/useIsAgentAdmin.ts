import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { checkIsAgentAdmin } from '../services/claw/clawSkillsService';
import { clawApiRequest } from '../services/claw/clawRequest';
import { useAuth } from './useAuth';

/** Shared agent-admin lookup used when deriving owner-equivalent permissions. */
export const useIsAgentAdmin = (): UseQueryResult<boolean, Error> => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['claw-agent-admin-status', user?.id],
    queryFn: () => checkIsAgentAdmin(user!.id),
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
  });
};

/**
 * The caller's canonical claw user id. Claw-owned ids (agent owners, shares, connector and
 * skill owners) use it, and it can differ from the Spaces user id.
 */
export const useClawUserId = (): string | undefined => {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ['claw-me', user?.id],
    queryFn: () => clawApiRequest<{ userId: string }>('/users/me', { userId: user!.id }),
    enabled: !!user?.id,
    staleTime: Infinity,
  });
  return data?.userId ?? user?.id;
};
