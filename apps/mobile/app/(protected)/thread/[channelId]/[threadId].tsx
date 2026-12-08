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

/**
 * The thread at the app's root, pushed over whatever screen shows: where a
 * parked thread's bubble opens it, so leaving lands back there. Only the
 * redesigned thread opens here; the fallbacks keep a stale link working if
 * the flag is off.
 */
export default function RootThreadRoute(): ReactElement {
  const redesigned = useConversationUi();
  const [v3] = useState(isChatV3Enabled);
  if (redesigned) {
    return (
      <Suspense fallback={null}>
        <ConversationThreadScreen />
      </Suspense>
    );
  }
  return v3 ? <ChatThreadScreenV3 /> : <ChatThreadScreenV2 />;
}
