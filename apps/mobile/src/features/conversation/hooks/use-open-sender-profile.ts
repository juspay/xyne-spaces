import { useCallback } from 'react';
import type { GestureResponderEvent } from 'react-native';

import { useChatUserProfileActionsSheet } from '@/src/features/chat/v2/components/chat/chat-user-profile-actions-sheet';

type Sender = {
  userId: string;
  displayName: string;
};

/**
 * The press handler for a sender's avatar or name, which opens the profile
 * actions sheet; null where no sheet is mounted. Stops the press from reaching
 * the message row beneath.
 */
export function useOpenSenderProfile({
  userId,
  displayName,
}: Sender): ((event: GestureResponderEvent) => void) | null {
  const profileActions = useChatUserProfileActionsSheet();
  const open = useCallback(
    (event: GestureResponderEvent): void => {
      event.stopPropagation();
      profileActions?.openUserProfileActions({ userId, displayName });
    },
    [displayName, profileActions, userId],
  );
  return profileActions ? open : null;
}
