import { useSyncExternalStore, type ReactElement } from 'react';
import { useGlobalSearchParams, useSegments } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';

import { useBubbleScope, useBubbles } from '../../hooks/use-bubbles';
import type { BubbleState } from '../../model/bubble-store';
import { getBubblesReturning, subscribeBubblesReturning } from '../../model/bubble-return-store';
import { bubblesShowOver } from '../../model/bubbles';
import { BubbleStack } from './bubble-stack';
import { BubbleWatch } from './bubble-watch';

/**
 * Parked threads, mounted once in the app's root shell: each one's watch
 * (its live look and agent feed, mounted only while it is parked), and the bubbles, which float over every screen except the thread
 * screen itself, calls and full-screen viewers. With nothing parked it reads
 * only the bubble store, so navigating never re-renders it.
 */
export function BubbleHost(): ReactElement | null {
  const bubbles = useBubbles(useBubbleScope());
  if (bubbles.parked.length === 0) return null;
  return <ParkedBubbles bubbles={bubbles} />;
}

/** The parked threads' watches and bubbles, following the route. */
function ParkedBubbles({ bubbles }: { bubbles: BubbleState }): ReactElement {
  const segments = useSegments();
  const focused = useIsFocused();
  const { threadId: shownThreadId } = useGlobalSearchParams<{ threadId?: string }>();
  // A thread opened from a bubble is leaving: the bubbles return with its exit.
  const returning = useSyncExternalStore(
    subscribeBubblesReturning,
    getBubblesReturning,
    getBubblesReturning,
  );

  return (
    <>
      {bubbles.parked.map(thread => (
        <BubbleWatch
          key={thread.threadId}
          channelId={thread.channelId}
          threadId={thread.threadId}
        />
      ))}
      <BubbleStack
        bubbles={bubbles}
        visible={
          returning ||
          (focused &&
            bubblesShowOver(
              segments,
              shownThreadId,
              bubbles.parked.map(thread => thread.threadId),
            ))
        }
      />
    </>
  );
}
