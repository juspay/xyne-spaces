import { queries } from '@xyne/shared/zero/queries';
import { useCallback, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { findZeroDraftForComposer } from '@/src/components/input-composer/utils/drafts';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { toast } from '@/src/ui/toast';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';
import type { ConversationParticipantRow } from '@/src/utils/threadsSnapshotCache';

export type ThreadActions = {
  markRead: (channelId: string, conversationId: string) => void;
  unfollow: (row: ConversationParticipantRow) => void;
};

type ThreadRows = {
  removeRow: (conversationId: string) => void;
  restoreRow: (row: ConversationParticipantRow) => void;
};

/**
 * What a thread card's menu does, shared by every card on the screen.
 *
 * Mark read is the call the thread screen makes when you leave a thread. It
 * also saves that thread's draft, and an empty one deletes it, so the synced
 * draft goes along with it untouched.
 *
 * Unfollow takes the thread out of the list and its saved snapshot, since the
 * list's live page only ever adds rows. Undo follows it again and puts it back.
 * A thread unfollowed or followed again anywhere else is the card's to show or
 * hide: it goes by the live subscription (see `useThreadCard`).
 */
export function useThreadActions({ removeRow, restoreRow }: ThreadRows): ThreadActions {
  const zero = useZero();
  const [drafts, draftsDetails] = useQuery(queries.userDrafts());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const draftsLoadedRef = useRef(false);
  draftsLoadedRef.current = draftsDetails.type === 'complete';

  const markRead = useCallback(
    (channelId: string, conversationId: string): void => {
      const timestamp = Date.now();
      const save = async (): Promise<void> => {
        // An empty draft deletes the synced one, so it has to be known before it can be kept.
        const rows = draftsLoadedRef.current
          ? draftsRef.current
          : await zero.run(queries.userDrafts(), { type: 'complete' });
        await awaitMutation(
          zero.mutate(
            mutators.activities.markThreadActivitiesAsReadV2({
              conversationId,
              timestamp,
              draftMessageId: uuidv4(),
              draftMessage:
                findZeroDraftForComposer(rows ?? [], channelId, conversationId)?.content ?? '',
              participantId: uuidv4(),
            }),
          ),
        );
      };
      void save().catch(() => {
        toast.error({ id: 'threads-mark-read', title: 'Couldn’t mark the thread read' });
      });
    },
    [zero],
  );

  const follow = useCallback(
    (row: ConversationParticipantRow): void => {
      restoreRow(row);
      const mutation = zero.mutate(
        mutators.conversations.subscribeToConversation({
          conversationId: row.conversationId,
          timestamp: Date.now(),
          participantId: uuidv4(),
        }),
      );
      void awaitMutation(mutation).catch(() => {
        removeRow(row.conversationId);
        toast.error({ id: 'threads-follow', title: 'Couldn’t follow the thread again' });
      });
    },
    [removeRow, restoreRow, zero],
  );

  const unfollow = useCallback(
    (row: ConversationParticipantRow): void => {
      removeRow(row.conversationId);
      const mutation = zero.mutate(
        mutators.conversations.unsubscribeFromConversation({ conversationId: row.conversationId }),
      );
      awaitMutation(mutation).then(
        () => {
          toast.success({
            id: 'threads-unfollow',
            title: 'Unfollowed thread',
            description: 'You won’t get its replies any more.',
            action: { label: 'Undo', onPress: () => follow(row) },
          });
        },
        () => {
          restoreRow(row);
          toast.error({ id: 'threads-unfollow', title: 'Couldn’t unfollow the thread' });
        },
      );
    },
    [follow, removeRow, restoreRow, zero],
  );

  return { markRead, unfollow };
}
