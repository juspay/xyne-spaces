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
import type { ActivityLike } from '@/src/features/activity/domain/activityTypes';
import { forgetSavedRows } from '@/src/machines/queryCacheMachine';
import {
  ACTIVITY_TABS,
  readActivitySnapshot,
  removeFromActivitySnapshots,
  type ActivityCursor,
} from '@/src/utils/activitySnapshotCache';

/** The session whose saved lists were checked already. */
let checkedZeroClientId: string | null = null;

type MissingRows = Map<string, number>;

const isIn =
  (missing: MissingRows) =>
  ({ id, updatedAt }: Pick<ActivityLike, 'id' | 'updatedAt'>): boolean =>
    (updatedAt ?? 0) <= (missing.get(id ?? '') ?? -1);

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

  // The missing rows and when they were last changed. A reply lifts a row: its newer copy stays.
  const deleted: MissingRows = new Map();
  await Promise.all(
    ACTIVITY_TABS.map(async tab => {
      const types = getActivityTypes(tab);
      const classification = getClassificationFilter(tab);
      const saved = readActivitySnapshot(currentUserId, workspaceId, tab)?.activities ?? [];
      const checkedUpTo = Date.now() - PUSH_LEAD_MS;
      // A saved list can also hold rows of other lists, which its pages do not return.
      let unchecked = selectVisibleActivities(saved, tab, false).filter(
        ({ actorAction }) => types.length === 0 || types.includes(actorAction ?? ''),
      );
      const missing: MissingRows = classification ? new Map() : deleted;
      let start: ActivityCursor | null = null;
      while (unchecked.length > 0) {
        const page: ActivityLike[] = await zero.run(
          buildUserActivitiesPaginatedV2Query({
            limit: ACTIVITY_FIRST_PAGE_SIZE,
            start,
            types,
            classification,
            showUnreadOnly: false,
          }),
          { type: 'complete' },
        );
        const isFullPage = page.length >= ACTIVITY_FIRST_PAGE_SIZE;
        const before = start?.updatedAt ?? checkedUpTo;
        const missingIds = getRemovedActivityIds(unchecked, page, isFullPage, before);
        for (const { id, updatedAt } of unchecked) {
          if (!id || !missingIds.has(id)) continue;
          missing.set(id, Math.max(updatedAt ?? 0, missing.get(id) ?? 0));
        }
        if (!isFullPage) break;
        // A full page says nothing about older rows: ask for the page that starts at those.
        const oldest = page[page.length - 1]?.updatedAt ?? 0;
        const seenIds = new Set(page.map(({ id }) => id));
        unchecked = unchecked.filter(
          ({ id, updatedAt }) => !seenIds.has(id) && (updatedAt ?? 0) < oldest,
        );
        start = { id: '', updatedAt: Math.max(...unchecked.map(row => row.updatedAt ?? 0)) + 1 };
      }
      if (classification) {
        // A row can also leave this list by being reclassified.
        removeFromActivitySnapshots(currentUserId, workspaceId, isIn(missing), [tab]);
      }
    }),
  );
  if (deleted.size === 0) return;
  removeFromActivitySnapshots(currentUserId, workspaceId, isIn(deleted));
  await forgetSavedRows(isIn(deleted));
};
