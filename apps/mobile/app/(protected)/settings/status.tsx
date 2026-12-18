import type { ReactElement } from 'react';
import { useRouter } from 'expo-router';

import { UpdateStatusSheet } from '@/src/components/user-profile/update-status-sheet';
import { useSelf } from '@/src/hooks/useUsers';
import {
  getActiveUserStatusContent,
  getActiveUserStatusEmoji,
  hasActiveCustomStatus,
} from '@/src/utils/statusUtils';

export default function StatusSettingsScreen(): ReactElement {
  const router = useRouter();
  const user = useSelf();
  const hasCustomStatus = hasActiveCustomStatus(user);

  return (
    <UpdateStatusSheet
      isOpen
      presentation='page'
      onOpenChange={open => {
        if (!open) router.back();
      }}
      currentStatus={
        hasCustomStatus
          ? {
              emoji: getActiveUserStatusEmoji(user) ?? null,
              content: getActiveUserStatusContent(user) ?? null,
              expiryAt: user?.statusExpiryAt ?? null,
            }
          : null
      }
    />
  );
}
