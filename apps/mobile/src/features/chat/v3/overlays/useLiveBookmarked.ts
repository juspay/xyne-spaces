import { useMemo, useState } from 'react';
import { BookmarkEntityType } from '@xyne/shared';

import { useUserBookmarks } from '@/src/hooks/useUserBookmarks';
import type { MessageRowModel } from '../model/chatRow.types';

/**
 * The sheet's row model with bookmark state from the live query, as in V2's sheet. Rows read the
 * bookmark cache only, and this query is what keeps it current, so it stays on from the first
 * open until the screen goes: the sheet closes on the tap, before the change comes back.
 */
export const useLiveBookmarked = (
  rowModel: MessageRowModel | undefined,
  isOpen: boolean,
): MessageRowModel | undefined => {
  const [opened, setOpened] = useState(isOpen);
  if (isOpen && !opened) setOpened(true);
  const { bookmarks, isEntityBookmarked } = useUserBookmarks({ enabled: isOpen || opened });
  const messageId = rowModel?.messageId;
  const live = bookmarks
    ? Boolean(messageId && isEntityBookmarked(messageId, BookmarkEntityType.MESSAGE))
    : undefined;
  return useMemo(
    () =>
      rowModel && live !== undefined && rowModel.isBookmarked !== live
        ? { ...rowModel, isBookmarked: live }
        : rowModel,
    [rowModel, live],
  );
};
