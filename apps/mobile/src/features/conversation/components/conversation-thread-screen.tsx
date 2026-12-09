import type { ReactElement } from 'react';

import { ChatThread } from '@/src/features/chat/v2/components/chat/chat-thread';
import { useChatThreadSurfaceGate } from '@/src/features/chat/v2/screens/useChatThreadSurfaceGate';
import { useJoinableChannel } from '@/src/hooks/useJoinableChannel';

import { useBubbleReturn } from '../hooks/use-bubbles';
import { CONVERSATION_THREAD_SKIN } from '../skin';
import { ConversationPaletteProvider } from './conversation-palette';

/**
 * The redesigned thread: the classic thread screen (its route gate and
 * `ChatThread`, so back, notifications and links work as there) with the
 * conversation's header, flat message rows, hold menu, jump arrow and typing bar.
 */
export const ConversationThreadScreen = (): ReactElement => {
  const {
    resolvedChannelId,
    resolvedThreadId,
    isTranscript,
    isSurfacePending,
    messageId,
    from,
    parsedOpenStartedAtMs,
    chatOpenAttemptId,
    telemetryNotificationOpenKind,
  } = useChatThreadSurfaceGate();
  const { shouldShowJoinChannel } = useJoinableChannel(resolvedChannelId);

  useBubbleReturn();

  return (
    <ConversationPaletteProvider canReact={!shouldShowJoinChannel}>
      <ChatThread
        channelId={resolvedChannelId}
        threadId={resolvedThreadId}
        composerInsetMode='screen'
        isTranscript={isTranscript === 'true'}
        isSurfacePending={isSurfacePending}
        {...(messageId ? { messageId } : {})}
        {...(from ? { from } : {})}
        openStartedAtMs={Number.isFinite(parsedOpenStartedAtMs) ? parsedOpenStartedAtMs : null}
        chatOpenAttemptId={chatOpenAttemptId}
        {...(telemetryNotificationOpenKind
          ? { notificationOpenKind: telemetryNotificationOpenKind }
          : {})}
        skin={CONVERSATION_THREAD_SKIN}
      />
    </ConversationPaletteProvider>
  );
};
