import { useEffect, useRef, useState } from 'react';
import {
  firePendingMutator,
  getAllPending,
  getCurrentSessionId,
  type PendingMessage,
} from '@xyne/shared/messages';

import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

/**
 * Unsent messages an earlier run left behind, for this workspace, that the server neither
 * rejected nor already has. Another workspace's message must go through that workspace's
 * connection; one the server has was delivered before the app closed (sending it again
 * would fail on the existing row and show a delivered message as failed).
 */
export const toResend = (
  entries: readonly PendingMessage[],
  sessionId: string,
  workspaceId: string | null,
  onServer: ReadonlySet<string> = new Set(),
): PendingMessage[] =>
  entries.filter(
    e =>
      e.sessionId !== sessionId &&
      !e.mutatorAppError &&
      e.workspaceId === workspaceId &&
      !onServer.has(e.messageId),
  );

/**
 * Sends again messages an earlier run of the app left unsent, as Signal
 * (RetryPendingSendsJob) and Telegram (checkUnsentMessages) do at launch. It first asks
 * the server which of them it already has, and sends only the rest, with the same
 * messageId. A send the server rejected stays failed for the user to retry or delete.
 */
export function useRetryUnsentAfterRestart(enabled: boolean): void {
  // `useZero()` returns a new proxy every render; it must not be an effect dependency.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const workspaceId = zero.context.workspaceId ?? null;
  // Earlier runs' entries exist only at startup; anything added later belongs to this run.
  const [ids] = useState(() =>
    toResend(getAllPending(), getCurrentSessionId(), workspaceId).map(e => e.messageId),
  );
  const [onServer, details] = useQuery(queries.messagesByIds({ messageIds: ids }), {
    enabled: enabled && ids.length > 0,
  });

  const done = useRef(false);
  useEffect(() => {
    if (done.current || details.type !== 'complete') return;
    done.current = true;
    const known = new Set(onServer.map(row => row.messageId));
    // Re-read: the user may have deleted a failed message meanwhile.
    for (const entry of toResend(getAllPending(), getCurrentSessionId(), workspaceId, known)) {
      firePendingMutator(zeroRef.current, entry);
    }
  }, [details.type, onServer, workspaceId]);
}
