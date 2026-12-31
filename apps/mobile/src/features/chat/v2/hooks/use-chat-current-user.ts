import { useMemo } from 'react';
import type { User } from '@xyne/shared';

import { useAuth } from '@/src/contexts/AuthContext';
import { useSelf } from '@/src/hooks/useUsers';

/** The signed-in member, known from the session until the directory has loaded. */
export const useChatCurrentUser = (): User | undefined => {
  const self = useSelf();
  const { user } = useAuth();
  return useMemo(() => {
    if (self || !user?.user_id) return self;
    return {
      id: user.user_id,
      name: user.name || 'You',
      picture: user.photo_url ?? null,
    } as User;
  }, [self, user?.name, user?.photo_url, user?.user_id]);
};
