import type { useZero } from '@/src/hooks/useZero';
import {
  getActivityTypes,
  getClassificationFilter,
} from '@/src/features/activity/domain/activityFilters';
import {
  ACTIVITY_FIRST_PAGE_SIZE,
  PUSH_LEAD_MS,
  buildUserActivitiesPaginatedV2Query,
} from '@/src/features/activity/domain/activityPaginatedQuery';
import {
  getRemovedActivityIds,
  selectVisibleActivities,
} from '@/src/features/activity/domain/activitySelectors';
import { forgetSavedRows } from '@/src/machines/queryCacheMachine';
import {
  ACTIVITY_TABS,
  readActivitySnapshot,
  removeFromActivitySnapshots,
} from '@/src/utils/activitySnapshotCache';

/** The session whose saved lists were checked already. */
let checkedZeroClientId: string | null = null;

/**
 * Removes from the saved lists what the server deleted, once per session. The Activity screen does
 * this for the list it shows; this covers the lists nobody opens.
 */
export const forgetDeletedActivities = async (
  zero: ReturnType<typeof useZero>,
  currentUserId: string,
  workspaceId: string,
): Promise<void> => {
  if (checkedZeroClientId === zero.clientID || zero.context.workspaceId !== workspaceId) return;
  checkedZeroClientId = zero.clientID;

  const deletedIds = new Set<string>();
  await Promise.all(
    ACTIVITY_TABS.map(async tab => {
      const types = getActivityTypes(tab);
      const classification = getClassificationFilter(tab);
      const saved = readActivitySnapshot(currentUserId, workspaceId, tab)?.activities ?? [];
      // A saved list can also hold rows of other lists, which this page does not return.
      const checkable = selectVisibleActivities(saved, tab, false).filter(
        ({ actorAction }) => types.length === 0 || types.includes(actorAction ?? ''),
      );
      if (checkable.length === 0) return;
      const checkedUpTo = Date.now() - PUSH_LEAD_MS;
      const page = await zero.run(
        buildUserActivitiesPaginatedV2Query({
          limit: ACTIVITY_FIRST_PAGE_SIZE,
          start: null,
          types,
          classification,
          showUnreadOnly: false,
        }),
        { type: 'complete' },
      );
      const isFullPage = page.length >= ACTIVITY_FIRST_PAGE_SIZE;
      const removedIds = getRemovedActivityIds(checkable, page, isFullPage, checkedUpTo);
      if (classification) {
        // A row can also leave this list by being reclassified.
        removeFromActivitySnapshots(
          currentUserId,
          workspaceId,
          ({ id }) => Boolean(id && removedIds.has(id)),
          [tab],
        );
      } else {
        removedIds.forEach(id => deletedIds.add(id));
      }
    }),
  );
  if (deletedIds.size === 0) return;
  const isDeleted = ({ id }: { id?: string }): boolean => Boolean(id && deletedIds.has(id));
  removeFromActivitySnapshots(currentUserId, workspaceId, isDeleted);
  await forgetSavedRows(isDeleted);
};
