import { useEffect, useMemo, useRef, useState } from 'react';

import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useQuery } from '@/src/hooks/useQuery';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import {
  storeUnreadActivities,
  unreadAnswersSoFar,
  useStoredActivities,
} from '@/src/features/chat/v3/local/directory/useActivities';
import { useDeferredLiveData } from '@/src/hooks/useDeferredLiveData';
import { useAuth } from '@/src/contexts/AuthContext';
import { useZero } from '@/src/hooks/useZero';
import { getString, USER_ID_KEY } from '@/src/services/localStorage';
import { queries } from '@/src/zero/queries';
import {
  getUnreadActivitySignature,
  selectActivitiesForWorkspace,
  selectActivityBadgeCount,
} from '@/src/features/activity/domain/activitySelectors';
import type { ActivityLike } from '@/src/features/activity/domain/activityTypes';
import { reconcileUnreadActivities } from '@/src/features/activity/sync/activitySyncReconciler';
import { useActivitySyncState } from '@/src/features/activity/sync/useActivitySyncState';

type ReconciledUnreadActivities = {
  activities: readonly ActivityLike[];
  liveSignatureAtStart: string;
};

export type ActivityBadgeModel = {
  count: number;
  hasLiveSource: boolean;
  unreadActivities: readonly ActivityLike[] | undefined;
};

export const useActivityBadgeModel = (): ActivityBadgeModel => {
  const { user } = useAuth();
  const zero = useZero();
  const syncState = useActivitySyncState();
  const [cachedUserId] = useState(() => getString(USER_ID_KEY) ?? '');
  const userId = user?.user_id ?? cachedUserId;
  const workspaceId = user?.workspaceId ?? zero.context.workspaceId ?? '';
  const liveDataEnabled = useDeferredLiveData({
    name: 'activity_badge',
    screen: 'activity_badge',
    hasInitialData: true,
    delayMs: 2_500,
    timeoutMs: 5_000,
    enabled: Boolean(userId && workspaceId),
  });

  const [rawUnreadActivities, unreadActivitiesDetails] = useCachedQuery(
    queries.userUnreadActivities(),
    {
      // Cache hydration remains available immediately. The live query is
      // delayed because its related channel materialization can be expensive
      // enough to compete with the first tab/list interaction.
      enabled: liveDataEnabled,
      ttl: '10m',
    },
  );
  const [reconciledUnreadActivities, setReconciledUnreadActivities] =
    useState<ReconciledUnreadActivities | null>(null);

  // Chat V3 (read once per mount): the unread set is the one stored in SQLite, once whole, with my
  // pending mark-as-reads shown. Zero's answers are written there; a live one (Zero's own view,
  // not the cache that trails it by a render) is the whole set.
  const isV3 = useChatV3OnMount();
  const stored = useStoredActivities(isV3, userId, workspaceId);
  const [liveUnread, liveUnreadDetails] = useQuery(queries.userUnreadActivities(), {
    enabled: isV3 && liveDataEnabled,
  });
  useEffect(() => {
    if (!isV3 || !userId || !workspaceId) return;
    if (liveUnreadDetails.type === 'complete') {
      storeUnreadActivities({ userId, workspaceId }, liveUnread, true);
    } else if (rawUnreadActivities && rawUnreadActivities.length > 0) {
      storeUnreadActivities({ userId, workspaceId }, rawUnreadActivities, false);
    }
  }, [isV3, liveUnread, liveUnreadDetails.type, rawUnreadActivities, userId, workspaceId]);
  const storedUnread = useMemo(
    () => (stored?.unread ? selectActivitiesForWorkspace(stored.unread, workspaceId) : null),
    [stored?.unread, workspaceId],
  );

  const hasLiveSource = unreadActivitiesDetails.type === 'complete';
  const liveUnreadActivities = useMemo(
    () => selectActivitiesForWorkspace(rawUnreadActivities, workspaceId),
    [rawUnreadActivities, workspaceId],
  );
  const liveSignature = useMemo(
    () => getUnreadActivitySignature(liveUnreadActivities),
    [liveUnreadActivities],
  );
  const liveSignatureRef = useRef(liveSignature);
  liveSignatureRef.current = liveSignature;
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const unreadActivities =
    storedUnread ?? reconciledUnreadActivities?.activities ?? liveUnreadActivities;
  const count = useMemo(
    () =>
      storedUnread || hasLiveSource || reconciledUnreadActivities
        ? selectActivityBadgeCount(unreadActivities)
        : 0,
    [hasLiveSource, reconciledUnreadActivities, storedUnread, unreadActivities],
  );

  useEffect(() => {
    if (
      !liveDataEnabled ||
      !userId ||
      !workspaceId ||
      syncState.refreshNonce === 0 ||
      (syncState.urgency !== 'immediate' && syncState.urgency !== 'deferred')
    ) {
      return;
    }

    let cancelled = false;
    const liveSignatureAtStart = liveSignatureRef.current;
    const storedAnswersAtStart = isV3 ? unreadAnswersSoFar() : 0;
    void reconcileUnreadActivities({
      zero: zeroRef.current,
      currentUserId: userId,
      workspaceId,
      refreshNonce: syncState.refreshNonce,
    })
      .then(result => {
        if (cancelled) {
          return;
        }

        // Chat V3: stored only if no newer live set came meanwhile (see `storeUnreadActivities`).
        if (isV3)
          storeUnreadActivities({ userId, workspaceId }, result, true, storedAnswersAtStart);
        setReconciledUnreadActivities({
          activities: result,
          liveSignatureAtStart,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setReconciledUnreadActivities(null);
        }
      });

    return (): void => {
      cancelled = true;
    };
  }, [isV3, liveDataEnabled, syncState.refreshNonce, syncState.urgency, userId, workspaceId]);

  useEffect(() => {
    if (reconciledUnreadActivities === null || !hasLiveSource) {
      return;
    }

    const reconciledSignature = getUnreadActivitySignature(reconciledUnreadActivities.activities);
    if (
      liveSignature === reconciledSignature ||
      liveSignature !== reconciledUnreadActivities.liveSignatureAtStart
    ) {
      setReconciledUnreadActivities(null);
    }
  }, [hasLiveSource, liveSignature, reconciledUnreadActivities]);

  return {
    count,
    hasLiveSource: hasLiveSource || storedUnread !== null,
    unreadActivities,
  };
};
