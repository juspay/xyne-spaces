import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { getCachedThreadTicketId } from '@/src/features/chat/navigation/threadTicketSurface';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

import { landingHintKey, surfaceRemountKey } from '../data/conversationRef';
import { lookUpMessage } from '../local/pendingMessageLookup';

import { ok, type OpenIntent, type Result } from '../intent/openIntent.types';
import { resolveLocation, type ChannelStatusSnapshot } from '../intent/resolveLocation';
import { canLandFromHint } from '../machine/revealPolicy';
import {
  localMessageCreatedAt,
  localNewestCreatedAt,
  storedChannelStatus,
  storedConversation,
  storedMessage,
} from '../local/lookup';
import type { ResolvedLocation } from '../intent/resolvedLocation';
import type { OpenFailure } from '../types/openFailure';
import { clearUserOwnership, hasUserOwnership } from './openOwnership';
import { resolveEpoch, resolveFor, subscribeResolveEpoch } from './resolveRetry';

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
 * One resolve per open (`intentKey`, the attempt of an unread open, and the landing hint: another
 * link into the chat on screen re-anchors it in place). Live channel-status ticks must not re-run
 * this or landing remounts on a new dataKey.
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
  const [resolved, setResolved] = useState<{
    openKey: string;
    epoch: number;
    result: Result<ResolvedLocation, OpenFailure>;
  } | null>(null);
  // The read position is frozen at the tap: later reads would move the divider.
  const frozenStatus = useRef<{
    openKey: string;
    status: ChannelStatusSnapshot | null;
  } | null>(null);
  const intentKey = intent?.intentKey ?? '';
  // Another open of the same chat (an unread open) resolves anew, as its screen remounts.
  const remountKey = intent ? surfaceRemountKey(intent) : '';
  // A new landing hint for the same screen resolves anew without a remount.
  const openKey = intent ? `${remountKey}|${landingHintKey(intent)}` : '';
  // Try again resolves anew; a result of an earlier attempt is not the answer.
  const epoch = useSyncExternalStore(subscribeResolveEpoch, () => resolveEpoch(intentKey));

  useEffect(() => {
    const current = intentRef.current;
    if (!current) {
      setResolved(null);
      return;
    }
    let cancelled = false;
    const zero = zeroRef.current;
    setResolved(null);
    clearUserOwnership(current.intentKey);
    void resolveLocation(current, {
      snapshotRows: snapshotRowsFor(current),
      readCachedTicketId: getCachedThreadTicketId,
      // Stored rows answer first (also offline); the server only for what is not stored. A
      // notification tap's HTTP answer and Zero race: the first one that has the message wins.
      runMessage: (messageId: string) =>
        lookUpMessage(messageId, {
          stored: () => storedMessage(current.hint.channelId, messageId),
          live: () =>
            zero.run(queries.getMessageForActivityV2({ messageId }), { type: 'complete' }),
        }),
      runConversation: async (conversationId: string) =>
        storedConversation(current.hint.channelId, conversationId) ??
        zero.run(queries.getConversationById({ conversationId }), { type: 'complete' }),
      readStoredConversation: storedConversation,
      // A notification's message that arrives after the open landed at the newest re-anchors
      // the open, unless the user has taken the list or this is no longer the open on screen.
      onLateMessage: late => {
        if (
          cancelled ||
          intentRef.current?.intentKey !== current.intentKey ||
          hasUserOwnership(current.intentKey)
        ) {
          return;
        }
        setResolved({ openKey, epoch, result: ok(late) });
      },
      readChannelStatus: channelId => {
        if (frozenStatus.current?.openKey !== remountKey) {
          frozenStatus.current = { openKey: remountKey, status: storedChannelStatus(channelId) };
        }
        return frozenStatus.current.status;
      },
    }).then(result => {
      if (cancelled) {
        return;
      }
      // A hint that can land the open carries on without the answer; an anchor cannot.
      if (!result.ok && result.error.reason === 'timeout' && canLandFromHint(current)) {
        return;
      }
      setResolved({ openKey, epoch, result });
    });
    return (): void => {
      cancelled = true;
      clearUserOwnership(current.intentKey);
    };
  }, [intentKey, openKey, remountKey, epoch]);

  return resolveFor(resolved, openKey, epoch);
};
