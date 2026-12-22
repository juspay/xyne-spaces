import { useMemo } from 'react';
import type { User } from '@xyne/shared/machines';
import { useActiveUsers, useActiveUserSearch } from '@xyne/shared/hooks';

import { useAuth } from '@/src/contexts/AuthContext';

import { browsePeople, searchPeople } from '../model/people';

/** Enough results to scroll through; past this the query wants refining. */
const SEARCH_LIMIT = 60;

/**
 * The people to pick from: everyone from A to Z, or the search results once
 * something is typed. Deactivated people never appear, and neither do you.
 *
 * The search is in memory over the workspace's users, so the caller should
 * hand it a deferred query to keep typing smooth on a large workspace.
 */
export function usePickablePeople(query: string): User[] {
  const { user } = useAuth();
  const selfId = user?.user_id;
  const people = useActiveUsers();
  const trimmed = query.trim();
  const results = useActiveUserSearch(trimmed, SEARCH_LIMIT);

  return useMemo(
    () => (trimmed.length > 0 ? searchPeople(results, selfId) : browsePeople(people, selfId)),
    [people, results, selfId, trimmed],
  );
}
