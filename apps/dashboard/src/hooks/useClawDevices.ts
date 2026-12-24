import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './useAuth';
import {
  addClawPasskey,
  currentClawDeviceId,
  listClawDevices,
  removeClawPasskey,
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
  /** Add a backup passkey, or remove the one with this id. Call from a click. */
  changePasskeys: (change: 'add' | { remove: string }) => Promise<void>;
  /** The passkey change in flight, if any. */
  changingPasskeys: 'add' | { remove: string } | undefined;
}

export const clawDevicesKey = (userId: string | undefined): [string, string | undefined] => [
  'claw-devices',
  userId,
];

/**
 * Whether this browser holds an approved Claw device key; undefined while it is read. Read
 * locally, so a revoke made elsewhere shows only once Claw refuses the key.
 */
export const useClawBrowserApproved = (): boolean | undefined => {
  const { user } = useAuth();
  const { data } = useQuery({
    // Under the devices key, so a revoke or an approval refreshes it too.
    queryKey: [...clawDevicesKey(user?.id), 'this-browser'],
    queryFn: async () => (await currentClawDeviceId()) !== undefined,
    staleTime: 60_000,
  });
  return data;
};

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

  const passkeys = useMutation({
    mutationFn: (change: 'add' | { remove: string }) =>
      change === 'add' ? addClawPasskey() : removeClawPasskey(change.remove),
    onSettled: () => queryClient.invalidateQueries({ queryKey: clawDevicesKey(userId) }),
  });

  return {
    data: list.data,
    isLoading: list.isLoading,
    isError: list.isError,
    revoke: revoke.mutateAsync,
    revoking: revoke.isPending ? revoke.variables : undefined,
    changePasskeys: passkeys.mutateAsync,
    changingPasskeys: passkeys.isPending ? passkeys.variables : undefined,
  };
};
