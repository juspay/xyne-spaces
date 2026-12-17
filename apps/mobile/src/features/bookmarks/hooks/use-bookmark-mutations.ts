import type { PromiseWithServerResult } from '@rocicorp/zero';
import { BookmarkEntityType } from '@xyne/shared';
import { useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { useZero } from '@/src/hooks/useZero';
import { Event, logger } from '@/src/utils/logger';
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
 * Every change the Bookmarks screen's cards and Undos make, one after
 * another across the screen: an Undo tapped while its change is still
 * applying waits for it, rather than asking for a row that is not there yet.
 * Setting a reminder in the tray goes through `useMessageReminder` instead,
 * outside this queue; its Undo comes after the tray's write has been sent.
 */
let queue: Promise<void> = Promise.resolve();

/**
 * The three bookmark mutators the Bookmarks screen changes and undoes with,
 * through that queue. A local failure, thrown or returned, is logged; the
 * shared instrumentation logs the server's.
 */
export function useBookmarkMutations(): BookmarkMutations {
  const zero = useZero();

  return useMemo(() => {
    const entityType = BookmarkEntityType.MESSAGE;
    const run = (name: string, start: () => PromiseWithServerResult): void => {
      const fail = (error: unknown): void =>
        logger.error(Event.ZERO_MUTATION_ERROR, { mutation: name, error });
      queue = queue.then(async () => {
        try {
          const result = await start().client;
          if (result.type === 'error') fail(result.error);
        } catch (error) {
          fail(error);
        }
      });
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
