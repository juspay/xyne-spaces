import { useCallback, useMemo } from 'react';
import { useSelector } from '@xstate/react';
import { v4 as uuidv4 } from 'uuid';
import { ChannelSortOrder } from '@xyne/shared';
import { useQuery } from './useQuery';
import { useZero } from './useZero';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { useStoredPreference } from '@/src/features/chat/v3/local/directory/sidebar';
import { enqueueOp, QUIET } from '@/src/features/chat/v3/local/ops/enqueue';
import { queries } from '@/src/zero/queries';
import { mutators } from '@/src/zero/mutators';
import {
  DEFAULT_CHANNEL_FILTER,
  type ChannelGroupPreference,
} from '@/src/components/chat/channel-list/channel-group-preferences';

type BuiltInPreference = Omit<ChannelGroupPreference, 'sortOrder'> & {
  sortOrder: ChannelSortOrder;
};
type ChannelGroupPreferences = {
  channels: BuiltInPreference;
  starred: BuiltInPreference;
  update: (group: 'channels' | 'starred', patch: Partial<BuiltInPreference>) => void;
};

export function useChannelGroupPreferences(): ChannelGroupPreferences {
  const zero = useZero();
  const [queried, details] = useQuery(queries.getCurrentUserPreference({}));
  const fallback = useSelector(stateMachineActor, state => state.context.userPreference);
  // Chat V3 (read once per mount): the preference is the one stored in SQLite (Zero's answers are
  // written there), and a change is a queued op, shown at once and sent when connected.
  const isV3 = useChatV3OnMount();
  const stored = useStoredPreference(
    isV3,
    { userId: zero.userID, workspaceId: zero.context.workspaceId },
    { rows: queried, isLive: details.type === 'complete' },
    fallback,
  );
  const preference = stored !== undefined ? stored : (queried ?? fallback);
  const update = useCallback(
    (
      group: 'channels' | 'starred',
      patch: Partial<Omit<ChannelGroupPreference, 'sortOrder'>> & { sortOrder?: ChannelSortOrder },
    ) => {
      const db = isV3 ? currentChatDb() : null;
      if (db) {
        const id = preference?.id ?? uuidv4();
        enqueueOp(
          db,
          { kind: 'groupPreference', id, group, ...patch, timestamp: Date.now() },
          QUIET,
        );
        return;
      }
      void zero.mutate(
        mutators.userPreference.setSidebarGroupPreference({
          id: preference?.id ?? uuidv4(),
          group,
          ...patch,
          timestamp: Date.now(),
        }),
      );
    },
    [isV3, preference?.id, zero],
  );
  return useMemo(
    () => ({
      channels: {
        filterMode: preference?.channelFilterMode ?? DEFAULT_CHANNEL_FILTER,
        sortOrder: preference?.channelSortOrder ?? ChannelSortOrder.RECENCY,
      },
      starred: {
        filterMode: preference?.starredFilterMode ?? DEFAULT_CHANNEL_FILTER,
        sortOrder: preference?.starredSortOrder ?? ChannelSortOrder.UNREAD,
      },
      update,
    }),
    [
      preference?.channelFilterMode,
      preference?.channelSortOrder,
      preference?.starredFilterMode,
      preference?.starredSortOrder,
      update,
    ],
  );
}
