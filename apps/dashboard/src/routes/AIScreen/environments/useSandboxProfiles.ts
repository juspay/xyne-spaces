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
import { clawAdminPasskeyHeaders } from '@/services/claw/clawDevice';
import { sandboxAdminActionErrorText } from '@/services/claw/sandboxEnvironmentRequestsService';
import {
  SANDBOX_PROFILE_DISABLE_ACTION,
  SANDBOX_PROFILE_ENABLE_ACTION,
} from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions';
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

/**
 * Turns a sandbox profile on (runs may use its repositories from then on) or off (no run gets them). Asks for the
 * admin's passkey for exactly that, on this profile (from the click), and sends it with the switch to Spaces, which
 * passes it on to claw-auth unchanged and then tells every open Environments page of the workspace to read the list
 * again. claw-auth's data plane checks the passkey is the signed-in Claw user's, for exactly this switch.
 */
export async function switchSandboxProfile({ key, enabled, userId }: ProfileSwitch): Promise<void> {
  if (!userId) throw new Error(`Sign in again to turn a profile ${enabled ? 'on' : 'off'}`);
  const headers = await clawAdminPasskeyHeaders(
    enabled ? SANDBOX_PROFILE_ENABLE_ACTION : SANDBOX_PROFILE_DISABLE_ACTION,
    key,
  );
  await apiInstance.post(
    `/sdlc/sandbox-profiles/${encodeURIComponent(key)}/enabled`,
    { enabled },
    { headers },
  );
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

/** Why a switch failed: Spaces' words, claw-auth's passed on by it, or the passkey prompt's. */
export const profileSwitchErrorText = (error: unknown, fallback: string): string =>
  isAxiosError(error)
    ? getApiErrorMessage(error, fallback)
    : sandboxAdminActionErrorText(error, fallback);
