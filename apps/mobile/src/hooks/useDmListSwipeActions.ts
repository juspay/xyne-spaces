import { useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';
import { stateMachineActor } from '@xyne/shared/machines';
import { findZeroDraftForComposer } from '@/src/components/input-composer/utils/drafts';
import { getZeroDraftFlushContent } from '@/src/components/input-composer/utils/flushComposerDraft';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { enqueueOp, QUIET, toggleStarLocal } from '@/src/features/chat/v3/local/ops/enqueue';
import { sendViewed, showChannelRead } from '@/src/features/chat/v3/read/useReadCursor';
import { haptics } from '@/src/utils/haptics';

export function useDmListSwipeActions(): {
  toggleStar: (channelId: string) => void;
  markAsRead: (channelId: string) => void;
  archive: (channelId: string) => void;
} {
  const zero = useZero();
  const [zeroDrafts] = useQuery(queries.userDrafts());
  // Chat V3 (read once per mount): star and archive are queued ops, shown at once and sent when
  // connected, after a restart too; mark as read is the chat screen's.
  const isV3 = useChatV3OnMount();

  const toggleStar = useCallback(
    (channelId: string) => {
      void haptics.toggleOn();
      const db = isV3 ? currentChatDb() : null;
      if (db) {
        // The second of two quick taps undoes the first, whatever the store shows yet.
        const status = stateMachineActor
          .getSnapshot()
          .context.userChannelStatuses.find(s => s.channelId === channelId);
        toggleStarLocal(db, channelId, status?.isStarred === true);
        return;
      }
      zero.mutate(mutators.channel.toggleStarred({ channelId, updatedAt: Date.now() }));
    },
    [isV3, zero],
  );

  const markAsRead = useCallback(
    (channelId: string) => {
      void haptics.success();
      const draftMessage = getZeroDraftFlushContent(
        channelId,
        findZeroDraftForComposer(zeroDrafts ?? [], channelId, undefined)?.content ?? '',
      );
      if (isV3) {
        const timestamp = Date.now();
        sendViewed(zero, channelId, timestamp, '', draftMessage);
        showChannelRead(channelId, timestamp, '');
        return;
      }
      void zero.mutate(
        mutators.channel.markChannelAsViewed({
          channelId,
          timestamp: Date.now(),
          draftMessageId: uuidv4(),
          draftMessage,
        }),
      );
    },
    [isV3, zero, zeroDrafts],
  );

  const archive = useCallback(
    (channelId: string) => {
      void haptics.success();
      stateMachineActor.send({
        type: 'UPDATE_USER_CHANNEL_STATUS',
        channelId,
        updates: { isClosed: true },
      });
      const db = isV3 ? currentChatDb() : null;
      if (db) {
        enqueueOp(db, { kind: 'close', channelId, timestamp: Date.now() }, QUIET);
        return;
      }
      void zero.mutate(mutators.channel.closeDm({ channelId, updatedAt: Date.now() }));
    },
    [isV3, zero],
  );

  return { toggleStar, markAsRead, archive };
}
