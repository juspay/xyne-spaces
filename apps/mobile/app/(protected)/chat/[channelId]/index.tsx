import { lazy, Suspense, useState, type ReactElement } from 'react';

import { useConversationUi } from '@/src/features/conversation/flag';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import ChatChannelScreenV2 from '@/src/features/chat/v2/screens/ChatChannelScreen';
import ChatChannelScreenV3 from '@/src/features/chat/v3/screens/ChatChannelScreen';

// Loaded only when the redesign is on, so a classic start never evaluates it.
const ConversationChannelScreen = lazy(() =>
  import('@/src/features/conversation/components/conversation-channel-screen').then(m => ({
    default: m.ConversationChannelScreen,
  })),
);

export default function ChatChannelRoute(): ReactElement {
  const [enabled] = useState(isChatV3Enabled);
  const conversationEnabled = useConversationUi();
  if (enabled) return <ChatChannelScreenV3 />;
  return conversationEnabled ? (
    <Suspense fallback={null}>
      <ConversationChannelScreen />
    </Suspense>
  ) : (
    <ChatChannelScreenV2 />
  );
}
