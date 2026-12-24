import { useEffect } from 'react';
import type { Zero } from '@rocicorp/zero';
import { useConnectionState } from '@rocicorp/zero/react';
import {
  firePendingMutator,
  getAllPending,
  getCurrentSessionId,
  isAutoRetryEligible,
  removePending,
  subscribePending,
  updatePending,
  type PendingMessage,
} from '@xyne/shared/messages';

import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

/** An older message may be out of date by now, so it waits for a manual retry. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The Zero client the queue was last handed to. Its writes live in memory and go with it. */
let queueClientId: string | null = null;

const isOwn = (zero: Zero, { senderId, workspaceId }: PendingMessage): boolean =>
  senderId === zero.userID && (workspaceId === null || workspaceId === zero.context.workspaceId);

/** `usePendingQueue` sends whatever is queued as whoever is signed in, so the rest leaves the queue. */
const holdOthers = (zero: Zero): void =>
  getAllPending()
    .filter(entry => !isOwn(zero, entry) && isAutoRetryEligible(entry))
    .forEach(({ messageId }) => updatePending(messageId, { zeroStateAtSend: 'disconnected' }));

/** Rejected messages are left out: they need a manual retry. */
const getOwn = (zero: Zero): PendingMessage[] =>
  getAllPending()
    .filter(
      entry =>
        isOwn(zero, entry) && !entry.mutatorAppError && Date.now() - entry.timestamp < MAX_AGE_MS,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

/** Messages Zero never took: not fired yet, or fired while it refuses writes. */
const getWaiting = (zero: Zero): PendingMessage[] =>
  getOwn(zero).filter(
    ({ mutatorFired, sendFailed, zeroStateAtSend }) =>
      !sendFailed &&
      (!mutatorFired || ['disconnected', 'error', 'closed'].includes(zeroStateAtSend)),
  );

/** Waiting for the connection: shown with the clock, not as "Not sent". */
const putInQueue = ({ messageId }: PendingMessage): void =>
  updatePending(messageId, {
    sessionId: getCurrentSessionId(),
    zeroStateAtSend: 'connecting',
    mutatorFired: false,
    sendFailed: false,
  });

/** Zero starts empty, and a send fired before its channel has loaded is rejected. */
async function loadIsDelivered(zero: Zero, entry: PendingMessage): Promise<boolean> {
  const complete = { type: 'complete' } as const;
  const { messageId, channelId, conversationId } = entry;
  const [messages] = await Promise.all([
    zero.run(queries.messagesByIds({ messageIds: [messageId] }), complete),
    zero.run(queries.getChannelById({ channelId }), complete),
    zero.run(queries.getChannelUserStatus({ channelId }), complete),
    entry.kind === 'thread' && zero.run(queries.getConversationById({ conversationId }), complete),
  ]);
  return messages.some(row => row.isSent);
}

/**
 * Sends messages written offline by themselves, once and in order, also after a restart.
 * Must run before `usePendingQueue`, whose own retry fires before the channel has loaded.
 */
export function usePendingResend(): void {
  const zero = useZero();
  const isConnected = useConnectionState().name === 'connected';

  useEffect(() => {
    holdOthers(zero);
    // After a restart or a manual reconnect, whatever was not confirmed goes back in the queue.
    if (queueClientId !== zero.clientID) {
      queueClientId = zero.clientID;
      getOwn(zero).forEach(putInQueue);
    }
    if (!isConnected) {
      const queueWaiting = (): void =>
        getWaiting(zero)
          .filter(entry => entry.mutatorFired || entry.zeroStateAtSend !== 'connecting')
          .forEach(putInQueue);
      queueWaiting();
      return subscribePending(queueWaiting);
    }

    const queue = getWaiting(zero);
    // Marked as being sent, so `usePendingQueue` leaves them alone.
    for (const { messageId } of queue) {
      updatePending(messageId, {
        sessionId: getCurrentSessionId(),
        zeroStateAtSend: 'connected',
        mutatorFired: true,
        timestamp: Date.now(),
      });
    }
    let isActive = true;
    void (async (): Promise<void> => {
      for (let entry = queue[0]; entry; entry = queue[0]) {
        const isDelivered = await loadIsDelivered(zero, entry).catch(() => null);
        // The connection dropped: the cleanup has put the rest back in the queue.
        if (!isActive) return;
        queue.shift();
        // Deleted by the user while it waited.
        if (!getAllPending().some(({ messageId }) => messageId === entry.messageId)) continue;
        if (isDelivered === null)
          updatePending(entry.messageId, { mutatorFired: false, sendFailed: true });
        else if (isDelivered) removePending(entry.messageId);
        else firePendingMutator(zero, entry);
      }
    })();
    return (): void => {
      isActive = false;
      queue.forEach(putInQueue);
    };
    // `useZero` returns a new proxy each render; the client id says when Zero is another one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zero.clientID, isConnected]);
}
