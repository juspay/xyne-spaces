import { lazy, Suspense, useState, type ReactElement } from 'react';

import { useConversationUi } from '@/src/features/conversation/flag';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import ChatThreadScreenV2 from '@/src/features/chat/v2/screens/ChatThreadScreen';
import ChatThreadScreenV3 from '@/src/features/chat/v3/screens/ChatThreadScreen';

// Loaded only when the redesign is on, so a classic start never evaluates it.
const ConversationThreadScreen = lazy(() =>
  import('@/src/features/conversation/components/conversation-thread-screen').then(m => ({
    default: m.ConversationThreadScreen,
  })),
);

export default function ChatThreadRoute(): ReactElement {
  const [enabled] = useState(isChatV3Enabled);
  const conversationThread = useConversationUi();
  if (conversationThread) {
    return (
      <Suspense fallback={null}>
        <ConversationThreadScreen />
      </Suspense>
    );
  }
  return enabled ? <ChatThreadScreenV3 /> : <ChatThreadScreenV2 />;
}
