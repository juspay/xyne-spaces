import { useCallback, useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';

import { markBubbleSeen, parkThread, unparkThread } from '../model/bubble-store';
import { useBubbleScope } from './use-bubbles';

type ParkThreadSource = {
  channelId: string;
  threadId: string;
  /** Leaves the thread once it is parked. */
  onBack: () => void;
};

/**
 * The thread header's "−": parks the open thread as a bubble (who it is and
 * how it reopens; what it shows is read live), then leaves it. Opening a
 * thread from the room lets its bubble go; one opened from its bubble keeps it
 * (hidden while the thread is open), so leaving the thread puts it back in its
 * bubble, as a chat head does. A bubble is put down by dropping it on Close.
 */
export function useParkThread({ channelId, threadId, onBack }: ParkThreadSource): () => void {
  const scope = useBubbleScope();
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

  return useCallback((): void => {
    if (scope !== null) parkThread(scope, { channelId, threadId, surface, scopeType });
    onBack();
  }, [channelId, onBack, scope, scopeType, surface, threadId]);
}
