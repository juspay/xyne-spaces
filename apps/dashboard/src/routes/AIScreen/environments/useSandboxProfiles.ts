import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import type { SdlcSandboxProfile, SdlcSandboxProfileList } from '@xyne/shared';
import { apiInstance } from '@/services/clients/apiClient';
import { turnOnSandboxProfile } from '@/services/claw/clawAdminService';
import { sandboxAdminActionErrorText } from '@/services/claw/sandboxEnvironmentRequestsService';
import { useClawUserId } from '@/hooks/useIsAgentAdmin';
import { getApiErrorMessage } from '@/utils/apiError';

export const SANDBOX_PROFILES_KEY = ['sdlc-sandbox-profiles'] as const;

/** `refreshKey` changes (e.g. the hub's repo ids) refetch it: which repos you can add to depends on them. */
export function useSandboxProfiles(refreshKey?: string): UseQueryResult<SdlcSandboxProfileList> {
  return useQuery({
    queryKey: [...SANDBOX_PROFILES_KEY, refreshKey ?? null],
    queryFn: async () =>
      (await apiInstance.get<SdlcSandboxProfileList>('/sdlc/sandbox-profiles')).data,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/** One switch of a profile, and the Claw user whose passkey says so. */
interface ProfileSwitch {
  key: string;
  enabled: boolean;
  userId: string | undefined;
}

/** Off goes through Spaces, whose admins may do it. On needs a passkey; see turnOnSandboxProfile. */
export async function switchSandboxProfile({ key, enabled, userId }: ProfileSwitch): Promise<void> {
  if (!enabled) {
    await apiInstance.post(`/sdlc/sandbox-profiles/${encodeURIComponent(key)}/enabled`, {
      enabled,
    });
    return;
  }
  if (!userId) throw new Error('Sign in again to turn a profile on');
  await turnOnSandboxProfile(userId, key);
}

export function useSetSandboxProfileEnabled(): UseMutationResult<
  void,
  Error,
  Pick<SdlcSandboxProfile, 'key' | 'enabled'>
> {
  const queryClient = useQueryClient();
  const userId = useClawUserId();
  return useMutation({
    mutationFn: to => switchSandboxProfile({ ...to, userId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SANDBOX_PROFILES_KEY });
      void queryClient.invalidateQueries({ queryKey: ['claw-sandbox-repos'] });
    },
  });
}

/** Why a switch failed: Spaces' own words for "off", claw-auth's and the passkey's for the rest. */
export const profileSwitchErrorText = (error: unknown, fallback: string): string =>
  isAxiosError(error)
    ? getApiErrorMessage(error, fallback)
    : sandboxAdminActionErrorText(error, fallback);
