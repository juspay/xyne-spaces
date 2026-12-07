import { useMemo } from 'react';
import type { User } from '@xyne/shared/machines';
import { useActiveUsers, useActiveUserSearch, useDmAffinityRank } from '@xyne/shared/hooks';

import { useAuth } from '@/src/contexts/AuthContext';

import { rankMessageResults, suggestPeople } from '../model/message-people';

/** Enough results to scroll through; past this the query wants refining. */
const SEARCH_LIMIT = 60;

/**
 * Who to message: the people you message most, then others, before anything
 * is typed; once something is, everyone who matches, with those people first.
 * Deactivated people never appear, and neither do you.
 *
 * The search is in memory over the workspace's users, so the caller should
 * hand it a deferred query to keep typing smooth on a large workspace.
 */
export function useMessagePeople(query: string): User[] {
  const { user } = useAuth();
  const selfId = user?.user_id;
  const people = useActiveUsers();
  const recentIds = useDmAffinityRank(selfId);
  const trimmed = query.trim();
  const results = useActiveUserSearch(trimmed, SEARCH_LIMIT);

  return useMemo(
    () =>
      trimmed.length > 0
        ? rankMessageResults(results, recentIds, selfId)
        : suggestPeople(people, recentIds, selfId),
    [people, recentIds, results, selfId, trimmed],
  );
}
