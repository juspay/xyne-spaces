import { useEffect, useSyncExternalStore } from 'react';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import { useAuth } from '@/src/contexts/AuthContext';

import { setBubblesReturning } from '../model/bubble-return-store';
import { bubblesFor, getBubbles, subscribeBubbles, type BubbleState } from '../model/bubble-store';

/** Whose parked threads are showing: the signed-in user in the active workspace. */
export function useBubbleScope(): string | null {
  const { user } = useAuth();
  return user ? `${user.workspaceId}:${user.user_id}` : null;
}

/** The parked threads `scope` may see, re-rendering when they change. */
export function useBubbles(scope: string | null): BubbleState {
  const current = useSyncExternalStore(subscribeBubbles, getBubbles, getBubbles);
  return bubblesFor(current, scope);
}

/**
 * Whether `scope` has `threadId` parked, re-rendering only when that flips,
 * not on each bubble's live look and agents.
 */
export function useIsThreadParked(scope: string | null, threadId: string): boolean {
  const isParked = (): boolean =>
    bubblesFor(getBubbles(), scope).parked.some(entry => entry.threadId === threadId);
  return useSyncExternalStore(subscribeBubbles, isParked, isParked);
}

/** Only the leave event the hook listens to, and the action that caused it. */
type RemoveNavigation = {
  addListener: (
    type: 'beforeRemove',
    listener: (event: { data: { action: { type: string } } }) => void,
  ) => () => void;
};

/**
 * For the thread screen: when it was opened from a bubble, the bubbles reappear
 * as soon as it starts to leave (a swap for another screen does not count).
 */
export function useBubbleReturn(): void {
  const navigation = useNavigation<RemoveNavigation>();
  const { bubble } = useLocalSearchParams<{ bubble?: string }>();
  const fromBubble = bubble === '1';

  useEffect(() => {
    if (!fromBubble) return undefined;
    const unsubscribe = navigation.addListener('beforeRemove', event => {
      if (event.data.action.type !== 'REPLACE') setBubblesReturning(true);
    });
    return (): void => {
      unsubscribe();
      setBubblesReturning(false);
    };
  }, [fromBubble, navigation]);
}
