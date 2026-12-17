import { ChannelScopeType } from '@xyne/shared';
import { useMemo } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useAllVisibleChannels } from '@/src/hooks/useChannels';
import { queries } from '@/src/zero/queries';

import { recentCallees, type Callee } from '../model/new-call';

/**
 * The same first page the Calls tab loads, so opening New call from it asks
 * the server for nothing new.
 */
const HISTORY_PAGE = 35;

/** People and public channels from your latest calls, newest first. */
export function useRecentCallees(): Callee[] {
  const { user } = useAuth();
  const channels = useAllVisibleChannels();
  const [history] = useCachedQuery(
    queries.userCallHistoryParticipantOnly({ limit: HISTORY_PAGE, start: null }),
  );

  const publicIds = useMemo(
    () => new Set(channels.filter(c => c.scopeType === ChannelScopeType.DEFAULT).map(c => c.id)),
    [channels],
  );

  return useMemo(
    () => recentCallees(history ?? [], user?.user_id, id => publicIds.has(id)),
    [history, publicIds, user?.user_id],
  );
}
