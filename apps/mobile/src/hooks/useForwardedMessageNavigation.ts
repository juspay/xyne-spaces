import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import type { ForwardedMessageData } from '@xyne/shared';

import {
  createChatOpenIntent,
  executeChatOpenIntent,
} from '@/src/features/chat/navigation/chatOpenIntent';
import { useUser } from '@/src/hooks/useUsers';

/** The server's name for a forwarded call message, whoever started the call. */
const CALL_AUTHOR_NAME = 'Xyne Call';

/**
 * Who wrote a forwarded message, named by the directory: the name inside the message is whatever
 * its sender put there. That name only stands in for someone the directory doesn't have.
 */
export const useForwardedAuthorName = (
  authorId: string | null | undefined,
  nameInMessage: string | null | undefined,
): string => {
  const author = useUser(authorId ?? '');
  if (nameInMessage === CALL_AUTHOR_NAME) return nameInMessage;
  return author?.name || nameInMessage || 'Unknown User';
};

export const useForwardedMessageNavigation = (): ((
  forwarded: ForwardedMessageData,
) => Promise<void>) => {
  const router = useRouter();

  return useCallback(
    async (forwarded: ForwardedMessageData): Promise<void> => {
      if (!forwarded.originalChannelId) return;
      const intent = createChatOpenIntent(
        {
          channelId: forwarded.originalChannelId,
          ...(forwarded.originalConversationId ? { origin: forwarded.originalConversationId } : {}),
          ...(forwarded.originalMessageId ? { messageId: forwarded.originalMessageId } : {}),
          openStartedAtMs: Date.now(),
        },
        'forward',
      );

      if (intent) {
        executeChatOpenIntent(router, intent);
      }
    },
    [router],
  );
};
