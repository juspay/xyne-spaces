import { queries } from '@xyne/shared/zero/queries';
import { useCallback, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { findZeroDraftForComposer } from '@/src/components/input-composer/utils/drafts';
import { getZeroDraftFlushContent } from '@/src/components/input-composer/utils/flushComposerDraft';
import { composerDraftLookupId } from '@/src/features/drafts-sent/drafts-sent-utils';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { toast } from '@/src/ui/toast';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';

export type ThreadActions = {
  /** Threads unfollowed from this screen, hidden until the list drops them. */
  unfollowed: ReadonlySet<string>;
  markRead: (channelId: string, conversationId: string) => void;
  unfollow: (conversationId: string) => void;
};

/**
 * What a thread card's menu does, shared by every card on the screen.
 *
 * Mark read is the call the thread screen makes when you leave a thread. It
 * also saves that thread's draft, and an empty one deletes it, so the draft in
 * progress goes along with it untouched.
 *
 * Unfollow hides the card at once; the list's live page only ever adds rows,
 * so it would otherwise linger. Undo follows it again.
 */
export function useThreadActions(): ThreadActions {
  const zero = useZero();
  const [drafts] = useQuery(queries.userDrafts());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [unfollowed, setUnfollowed] = useState<ReadonlySet<string>>(() => new Set());

  const setHidden = useCallback((conversationId: string, hidden: boolean): void => {
    setUnfollowed(previous => {
      const next = new Set(previous);
      if (hidden) next.add(conversationId);
      else next.delete(conversationId);
      return next;
    });
  }, []);

  const markRead = useCallback(
    (channelId: string, conversationId: string): void => {
      const saved =
        findZeroDraftForComposer(draftsRef.current ?? [], channelId, conversationId)?.content ?? '';
      const mutation = zero.mutate(
        mutators.activities.markThreadActivitiesAsReadV2({
          conversationId,
          timestamp: Date.now(),
          draftMessageId: uuidv4(),
          draftMessage: getZeroDraftFlushContent(
            composerDraftLookupId(channelId, conversationId),
            saved,
          ),
          participantId: uuidv4(),
        }),
      );
      void awaitMutation(mutation).catch(() => {
        toast.error({ id: 'threads-mark-read', title: 'Couldn’t mark the thread read' });
      });
    },
    [zero],
  );

  const follow = useCallback(
    (conversationId: string): void => {
      setHidden(conversationId, false);
      const mutation = zero.mutate(
        mutators.conversations.subscribeToConversation({
          conversationId,
          timestamp: Date.now(),
          participantId: uuidv4(),
        }),
      );
      void awaitMutation(mutation).catch(() => {
        setHidden(conversationId, true);
        toast.error({ id: 'threads-follow', title: 'Couldn’t follow the thread again' });
      });
    },
    [setHidden, zero],
  );

  const unfollow = useCallback(
    (conversationId: string): void => {
      setHidden(conversationId, true);
      const mutation = zero.mutate(
        mutators.conversations.unsubscribeFromConversation({ conversationId }),
      );
      awaitMutation(mutation).then(
        () => {
          toast.success({
            id: 'threads-unfollow',
            title: 'Unfollowed thread',
            description: 'You won’t get its replies any more.',
            action: { label: 'Undo', onPress: () => follow(conversationId) },
          });
        },
        () => {
          setHidden(conversationId, false);
          toast.error({ id: 'threads-unfollow', title: 'Couldn’t unfollow the thread' });
        },
      );
    },
    [follow, setHidden, zero],
  );

  return { unfollowed, markRead, unfollow };
}
