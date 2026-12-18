import type { PromiseWithServerResult } from '@rocicorp/zero';
import { BookmarkEntityType } from '@xyne/shared';
import { useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { useZero } from '@/src/hooks/useZero';
import { runQueuedMutation } from '@/src/utils/queued-mutation';
import { mutators } from '@/src/zero/mutators';

export type BookmarkMutations = {
  /** `add`: brings a done or removed bookmark back with this metadata. */
  revive: (entityId: string, metadata: unknown) => void;
  /** `updateMetadata`: an active bookmark's. */
  rewrite: (entityId: string, metadata: unknown) => void;
  /** `remove`: done, or gone. */
  finish: (entityId: string, markAsDone: boolean) => void;
};

/**
 * The three bookmark mutators the Bookmarks screen changes and undoes with,
 * through the card lists' shared queue (`runQueuedMutation`). Setting a
 * reminder in the tray goes through `useMessageReminder` instead, outside the
 * queue; its Undo comes after the tray's write has been sent.
 */
export function useBookmarkMutations(): BookmarkMutations {
  const zero = useZero();

  return useMemo(() => {
    const entityType = BookmarkEntityType.MESSAGE;
    const run = (name: string, start: () => PromiseWithServerResult): void => {
      void runQueuedMutation(name, start);
    };

    return {
      revive: (entityId, metadata) =>
        run('bookmark.add', () =>
          zero.mutate(
            mutators.bookmark.add({
              entityId,
              entityType,
              bookmarkId: uuidv4(),
              timestamp: Date.now(),
              metadata,
            }),
          ),
        ),
      rewrite: (entityId, metadata) =>
        run('bookmark.updateMetadata', () =>
          zero.mutate(
            mutators.bookmark.updateMetadata({
              entityId,
              entityType,
              metadata,
              timestamp: Date.now(),
            }),
          ),
        ),
      finish: (entityId, markAsDone) =>
        run('bookmark.remove', () =>
          zero.mutate(
            mutators.bookmark.remove({ entityId, entityType, timestamp: Date.now(), markAsDone }),
          ),
        ),
    };
  }, [zero]);
}
