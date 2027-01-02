import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import type { ForwardedMessageData } from '@xyne/shared';

import {
  createChatOpenIntent,
  executeChatOpenIntent,
} from '@/src/features/chat/navigation/chatOpenIntent';
import { useUserLookup } from '@/src/hooks/useUsers';

/** The server's name for a forwarded call message, whoever started the call. */
const CALL_AUTHOR_NAME = 'Xyne Call';
const UNKNOWN_AUTHOR_NAME = 'Unknown User';

/**
 * Who wrote a forwarded message, named by the directory: the name inside the message is whatever
 * its sender put there. For someone the directory doesn't have, that name is marked as unproven.
 */
export const useForwardedAuthorName = (
  authorId: string | null | undefined,
  nameInMessage: string | null | undefined,
): string => {
  const { user: author, isResolving } = useUserLookup(authorId ?? '');
  if (nameInMessage === CALL_AUTHOR_NAME) return nameInMessage;
  if (author?.name) return author.name;
  if (!nameInMessage || nameInMessage === UNKNOWN_AUTHOR_NAME) return UNKNOWN_AUTHOR_NAME;
  // The mark goes first, where a long name cannot push it out of sight.
  return isResolving ? nameInMessage : `Not verified: ${nameInMessage}`;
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
