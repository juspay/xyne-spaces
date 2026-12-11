import { useCallback, useMemo } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import { useUsers } from '@/src/hooks/useUsers';
import { getUserDisplayName } from '@/src/utils/channel-utils';

export type MessageLabels = {
  /** "You", the sender's display name, or the server's name for them. */
  sender: (senderId: string | undefined, fallback: string) => string;
};

/**
 * Names for a message hit, from what is synced on the device. The server names
 * people by handle; this is the name the rest of the app shows. Anyone not
 * synced keeps the server's name.
 */
export function useMessageLabels(): MessageLabels {
  const { user } = useAuth();
  const currentUserId = user?.user_id ?? '';
  const users = useUsers();

  const usersById = useMemo(() => new Map(users.map(person => [person.id, person])), [users]);

  const sender = useCallback(
    (senderId: string | undefined, fallback: string): string => {
      if (!senderId) return fallback;
      if (senderId === currentUserId) return 'You';
      const person = usersById.get(senderId);
      return person ? getUserDisplayName(person) || fallback : fallback;
    },
    [currentUserId, usersById],
  );

  return useMemo(() => ({ sender }), [sender]);
}
