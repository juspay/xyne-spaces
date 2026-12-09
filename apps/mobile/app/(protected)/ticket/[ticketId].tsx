import { useLocalSearchParams, Stack } from 'expo-router';
import { lazy, Suspense, type ReactElement } from 'react';

import { useConversationUi } from '@/src/features/conversation/flag';
import { TicketDetailsScreen } from '@/src/screens/TicketDetailsScreen';
import type { TicketDetailsScreenProps } from '@/src/screens/ticket-details/use-ticket-details-controller';

// Loaded only when the redesign is on, so a classic start never evaluates it.
const TicketPageScreen = lazy(() =>
  import('@/src/features/conversation/components/ticket-page').then(m => ({
    default: m.TicketPageScreen,
  })),
);

export default function TicketDetailsRoute(): ReactElement {
  const conversationUi = useConversationUi();
  const {
    ticketId,
    selectedTab,
    channelId,
    threadId,
    messageId,
    from,
    source,
    createdAt,
    openStartedAtMs,
    chatOpenAttemptId,
  } = useLocalSearchParams<{
    ticketId: string;
    selectedTab?: string;
    channelId?: string;
    threadId?: string;
    messageId?: string;
    from?: string;
    source?: string;
    createdAt?: string;
    openStartedAtMs?: string;
    chatOpenAttemptId?: string;
  }>();

  const resolvedSelectedTab =
    selectedTab === 'thread'
      ? 'thread'
      : selectedTab === 'overview' || selectedTab === 'details'
        ? 'overview'
        : undefined;
  const parsedOpenStartedAtMs = Number(openStartedAtMs);
  const screenProps: TicketDetailsScreenProps = {
    ticketId: ticketId ?? '',
    ...(resolvedSelectedTab ? { selectedTab: resolvedSelectedTab } : {}),
    ...(channelId ? { fallbackChannelId: channelId } : {}),
    ...(threadId ? { fallbackThreadId: threadId } : {}),
    ...(messageId ? { targetMessageId: messageId } : {}),
    ...(from ? { from } : {}),
    ...(source ? { source } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(chatOpenAttemptId ? { chatOpenAttemptId } : {}),
    ...(Number.isFinite(parsedOpenStartedAtMs) ? { openStartedAtMs: parsedOpenStartedAtMs } : {}),
  };

  return (
    <>
      {/* Keep back gesture edge-only so mid-screen horizontal swipes can own tab paging. */}
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      {conversationUi ? (
        <Suspense fallback={null}>
          <TicketPageScreen {...screenProps} />
        </Suspense>
      ) : (
        <TicketDetailsScreen {...screenProps} />
      )}
    </>
  );
}
