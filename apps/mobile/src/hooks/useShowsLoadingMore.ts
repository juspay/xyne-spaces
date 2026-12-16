import { useConnectionState } from '@rocicorp/zero/react';

import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { showsLoadingMore } from '@/src/providers/zeroClientState';

/** A list's load-more footer, hidden under Chat V3 while Zero is not connected (see `showsLoadingMore`). */
export function useShowsLoadingMore(loadingMore: boolean): boolean {
  const isV3 = useChatV3OnMount();
  const connection = useConnectionState().name;
  return showsLoadingMore(loadingMore, isV3, connection);
}
