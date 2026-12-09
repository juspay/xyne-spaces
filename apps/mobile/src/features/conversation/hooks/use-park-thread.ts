import { useCallback, useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';

import { markBubbleSeen, parkThread, unparkThread } from '../model/bubble-store';
import { useBubbleScope, useIsThreadParked } from './use-bubbles';

type ParkThreadSource = {
  channelId: string;
  threadId: string;
  /** Leaves the thread once it is parked. */
  onBack: () => void;
};

type ParkThread = {
  /** The thread is parked: opened from its bubble, which it goes back into on leaving. */
  isParked: boolean;
  /** Parks it and leaves. */
  park: () => void;
  /** Lets its bubble go and stays, so leaving puts nothing back. */
  unpark: () => void;
};

/**
 * The thread header's Keep as bubble, or Remove bubble once it is one. The
 * bubble store is the one place this lives: the menu reads whether the thread
 * is parked from it, never from how the thread was opened.
 *
 * Parking keeps who the thread is and how it reopens (what it shows is read
 * live), then leaves it. Opening a thread from the conversation lets its bubble go;
 * one opened from its bubble keeps it (hidden while the thread is open), so
 * leaving the thread puts it back in its bubble, as a chat head does. Remove
 * bubble, or dropping the bubble on Close, puts it down.
 */
export function useParkThread({ channelId, threadId, onBack }: ParkThreadSource): ParkThread {
  const scope = useBubbleScope();
  const isParked = useIsThreadParked(scope, threadId);
  const { surface, scopeType, bubble } = useLocalSearchParams<{
    surface?: string;
    scopeType?: string;
    bubble?: string;
  }>();
  const fromBubble = bubble === '1';

  useEffect(() => {
    if (fromBubble) markBubbleSeen(threadId);
    else unparkThread(threadId);
  }, [fromBubble, threadId]);

  const park = useCallback((): void => {
    if (scope !== null) parkThread(scope, { channelId, threadId, surface, scopeType });
    onBack();
  }, [channelId, onBack, scope, scopeType, surface, threadId]);
  const unpark = useCallback((): void => unparkThread(threadId), [threadId]);

  return { isParked, park, unpark };
}
