import { useCallback } from 'react';

import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { stateMachineActor } from '@xyne/shared/machines';
import { haptics } from '@/src/utils/haptics';

export function useDmListSwipeActions() {
  const zero = useZero();

  const toggleStar = useCallback(
    (channelId: string) => {
      void haptics.toggleOn();
      zero.mutate(mutators.channel.toggleStarred({ channelId, updatedAt: Date.now() }));
    },
    [zero],
  );

  const markAsRead = useCallback(
    (channelId: string) => {
      void haptics.success();
      void zero.mutate(
        mutators.channel.markChannelAsViewed({
          channelId,
          timestamp: Date.now(),
        }),
      );
    },
    [zero],
  );

  const archive = useCallback(
    (channelId: string) => {
      void haptics.success();
      stateMachineActor.send({
        type: 'UPDATE_USER_CHANNEL_STATUS',
        channelId,
        updates: { isClosed: true },
      });
      void zero.mutate(mutators.channel.closeDm({ channelId, updatedAt: Date.now() }));
    },
    [zero],
  );

  return { toggleStar, markAsRead, archive };
}
