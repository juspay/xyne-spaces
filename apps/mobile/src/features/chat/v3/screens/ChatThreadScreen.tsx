import { type ReactElement, useCallback } from 'react';
import { BackHandler, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  ThreadHeaderV3,
  getThreadHeaderCollapsedHeight,
} from '@/src/components/chat/thread-header-v3';
import { useReportNotificationPhase } from '@/src/observability/logging/hooks/notification/useReportNotificationPhase';

import { surfaceRemountKey } from '../data/conversationRef';
import { ListError } from '../list/ListError';
import { ListSkeleton } from '../list/ListSkeleton';
import { ChatConversation } from './ChatConversation';
import { useReleaseChatOpen } from './useReleaseChatOpen';
import { useThreadSurfaceGate } from './useThreadSurfaceGate';

const ROOT = 'flex-1 bg-chat-screen' as const;

export default function ChatThreadScreen(): ReactElement {
  const insets = useSafeAreaInsets();
  useReportNotificationPhase('chat_visible');
  const { parsed, location, channelId, threadId, isTranscript, isResolverHost } =
    useThreadSurfaceGate();
  useReleaseChatOpen(channelId);
  const router = useRouter();

  // v2 `chat-thread`: with no history (cold-start notification) back lands on the channel.
  const onBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace({ pathname: '/chat/[channelId]', params: { channelId } });
  }, [channelId, router]);
  const ticketRedirect = location?.ok === true && location.value.surface.kind === 'ticket-thread';
  useFocusEffect(
    useCallback(() => {
      // The redirect replaces this screen; a back meanwhile would act on the route it leaves.
      if (ticketRedirect) {
        return undefined;
      }
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        onBack();
        return true;
      });
      return (): void => subscription.remove();
    }, [onBack, ticketRedirect]),
  );

  if (ticketRedirect && !isResolverHost) {
    return (
      <View className={ROOT}>
        <ThreadHeaderV3 channelId={channelId} threadId={threadId} onBack={onBack} />
        <View pointerEvents='none' style={{ height: getThreadHeaderCollapsedHeight(insets.top) }} />
        <ListSkeleton count={5} />
      </View>
    );
  }

  if (!parsed.ok) {
    return (
      <View className={ROOT}>
        <ThreadHeaderV3 channelId={channelId} threadId={threadId} onBack={onBack} />
        <View pointerEvents='none' style={{ height: getThreadHeaderCollapsedHeight(insets.top) }} />
        <ListError failure={parsed.error} />
      </View>
    );
  }

  return (
    <View key={surfaceRemountKey(parsed.value)} className={ROOT}>
      <ThreadHeaderV3
        onBack={onBack}
        channelId={parsed.value.surface.channelId}
        threadId={
          parsed.value.surface.kind === 'channel' ? threadId : parsed.value.surface.threadId
        }
      />
      <View pointerEvents='none' style={{ height: getThreadHeaderCollapsedHeight(insets.top) }} />
      <ChatConversation intent={parsed.value} location={location} isTranscript={isTranscript} />
    </View>
  );
}
