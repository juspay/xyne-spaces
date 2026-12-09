import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './useAuth';
import {
  currentClawDeviceId,
  listClawDevices,
  revokeClawDevice,
  type ClawDeviceList,
  type ClawDeviceRevokeTarget,
} from '../services/claw/clawDevice';

export interface ClawDevicesData extends ClawDeviceList {
  /** This browser's device id, when it is approved. */
  currentDeviceId: string | undefined;
}

export interface ClawDevicesResult {
  data: ClawDevicesData | undefined;
  isLoading: boolean;
  isError: boolean;
  revoke: (target: ClawDeviceRevokeTarget) => Promise<void>;
  /** The revoke in flight, if any. */
  revoking: ClawDeviceRevokeTarget | undefined;
}

export const clawDevicesKey = (userId: string | undefined): [string, string | undefined] => [
  'claw-devices',
  userId,
];

/** The user's approved browsers, passkeys and scheduled jobs (Claw settings → Devices). */
export const useClawDevices = (): ClawDevicesResult => {
  const { user } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();

  const list = useQuery({
    queryKey: clawDevicesKey(userId),
    queryFn: async (): Promise<ClawDevicesData> => {
      const [devices, currentDeviceId] = await Promise.all([
        listClawDevices(),
        currentClawDeviceId(),
      ]);
      return { ...devices, currentDeviceId };
    },
    enabled: !!userId,
  });

  const revoke = useMutation({
    mutationFn: revokeClawDevice,
    onSettled: () => queryClient.invalidateQueries({ queryKey: clawDevicesKey(userId) }),
  });

  return {
    data: list.data,
    isLoading: list.isLoading,
    isError: list.isError,
    revoke: revoke.mutateAsync,
    revoking: revoke.isPending ? revoke.variables : undefined,
  };
};
