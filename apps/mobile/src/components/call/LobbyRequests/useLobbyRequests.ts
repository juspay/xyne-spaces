import { useCallback, useMemo, useState } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useUsers } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { canAdmit, lobbyRequests, type LobbyRequest, type LobbyRow } from './lobby.utils';

export type LobbyState = {
  /** May this person let people in: the host, or anyone already in the call. */
  canAct: boolean;
  /** Who is waiting, oldest first. Empty for someone who may not let people in. */
  requests: LobbyRequest[];
  /** The request being admitted or declined, if any. */
  busyId: string | null;
  admit: (request: LobbyRequest) => Promise<void>;
  decline: (request: LobbyRequest) => Promise<void>;
};

/**
 * The call's lobby: who is asking to join, and admitting or declining them.
 * Read from the active call's participants, where a waiting person is a row
 * asking to join; the guest's page notices the answer on its own.
 */
export function useLobbyRequests(externalCallId: string, isHost: boolean): LobbyState {
  const zero = useZero();
  const { user } = useAuth();
  const me = (user?.user_id as string | undefined) ?? '';
  const users = useUsers();
  const [activeCalls] = useCachedQuery(queries.userActiveCalls());
  const [busyId, setBusyId] = useState<string | null>(null);

  const call = activeCalls?.find(c => c.externalId === externalCallId);
  const internalCallId = call?.id;
  const rows = useMemo(
    () => (call?.participants as unknown as LobbyRow[] | undefined) ?? [],
    [call],
  );
  const names = useMemo(() => new Map(users.map(u => [u.id, u.name])), [users]);

  const canAct = canAdmit(rows, me, isHost);
  const requests = useMemo(
    () => (canAct ? lobbyRequests(rows, userId => names.get(userId) ?? undefined) : []),
    [canAct, rows, names],
  );

  const answer = useCallback(
    async (request: LobbyRequest, admit: boolean): Promise<void> => {
      if (!internalCallId || busyId) return;
      setBusyId(request.participantId);
      void haptics.buttonTap();
      try {
        const args = { callId: internalCallId, participantId: request.participantId };
        await zero.mutate(
          admit
            ? mutators.calls.approveLobbyRequest(args)
            : mutators.calls.rejectLobbyRequest(args),
        );
      } catch {
        toast.error({
          id: 'lobby-answer-failed',
          title: admit ? `Couldn't let ${request.name} in` : `Couldn't decline ${request.name}`,
          description: 'Check your connection and try again.',
        });
      } finally {
        setBusyId(null);
      }
    },
    [internalCallId, busyId, zero],
  );

  return {
    canAct,
    requests,
    busyId,
    admit: request => answer(request, true),
    decline: request => answer(request, false),
  };
}
