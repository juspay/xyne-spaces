import { useEffect, useRef, useState } from 'react';

import { getCachedThreadTicketId } from '@/src/features/chat/navigation/threadTicketSurface';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

import type { OpenIntent, Result } from '../intent/openIntent.types';
import { resolveLocation } from '../intent/resolveLocation';
import {
  localMessageCreatedAt,
  localNewestCreatedAt,
  storedConversation,
  storedMessage,
} from '../local/lookup';
import type { ResolvedLocation } from '../intent/resolvedLocation';
import type { OpenFailure } from '../types/openFailure';

// Stored rows only: the opened message if it is stored, and the newest stored row (for the
// unread boundary's staleness check).
const snapshotRowsFor = (intent: OpenIntent): unknown[] => {
  const storedAt = localMessageCreatedAt(intent);
  const newestAt = localNewestCreatedAt(intent);
  return [
    ...(storedAt > 0 ? [{ messageId: intent.hint.messageId, createdAt: storedAt }] : []),
    ...(newestAt > 0 ? [{ createdAt: newestAt }] : []),
  ];
};

/**
 * One resolve per `intentKey`. Live channel-status ticks must not re-run this
 * or landing remounts on a new dataKey.
 */
export const useResolveLocation = (
  intent: OpenIntent | null,
): Result<ResolvedLocation, OpenFailure> | null => {
  // `useZero()` returns a new proxy every render; as an effect dependency it
  // re-ran the resolve on every render and the open never left `pending`.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const intentRef = useRef(intent);
  intentRef.current = intent;
  const [resolved, setResolved] = useState<Result<ResolvedLocation, OpenFailure> | null>(null);
  const intentKey = intent?.intentKey ?? '';

  useEffect(() => {
    const current = intentRef.current;
    if (!current) {
      setResolved(null);
      return;
    }
    let cancelled = false;
    const zero = zeroRef.current;
    setResolved(null);
    void resolveLocation(current, {
      snapshotRows: snapshotRowsFor(current),
      readCachedTicketId: getCachedThreadTicketId,
      // Stored rows answer first (also offline); the server only for what is not stored.
      runMessage: async (messageId: string) =>
        storedMessage(current.hint.channelId, messageId) ??
        zero.run(queries.getMessageForActivityV2({ messageId }), { type: 'complete' }),
      runConversation: async (conversationId: string) =>
        storedConversation(current.hint.channelId, conversationId) ??
        zero.run(queries.getConversationById({ conversationId }), { type: 'complete' }),
      readChannelStatus: () => null,
    }).then(result => {
      if (cancelled) {
        return;
      }
      if (!result.ok && result.error.reason === 'timeout') {
        return;
      }
      setResolved(result);
    });
    return (): void => {
      cancelled = true;
    };
  }, [intentKey]);

  return resolved;
};
