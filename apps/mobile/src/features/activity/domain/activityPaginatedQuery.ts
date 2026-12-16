import { ActivityClassification } from '@xyne/shared';

import { queries } from '@/src/zero/queries';
import type { ActivityCursor } from '@/src/utils/activitySnapshotCache';

import type { ActivityActorFilter } from './activityActorFilter';

export const ACTIVITY_FIRST_PAGE_SIZE = 20;

type BuildUserActivitiesPaginatedV2QueryArgs = {
  limit: number;
  start: ActivityCursor | null;
  types: string[];
  classification?: ActivityClassification[] | undefined;
  showUnreadOnly: boolean;
  actor?: ActivityActorFilter | undefined;
};

export const buildUserActivitiesPaginatedV2Query = ({
  limit,
  start,
  types,
  classification,
  showUnreadOnly,
  actor,
}: BuildUserActivitiesPaginatedV2QueryArgs): ReturnType<typeof queries.userActivitiesPaginatedV2> =>
  queries.userActivitiesPaginatedV2({
    limit,
    start,
    types,
    classification,
    ...(showUnreadOnly ? { isRead: false } : {}),
    ...(actor?.types && actor.types.length > 0 ? { actorTypes: [...actor.types] } : {}),
    ...(actor?.id ? { actorId: actor.id } : {}),
  });

/**
 * A page of the feed handed to Chat V3's store. `range`, only for an unfiltered page fetched from
 * `start` (null: the top): the page is the whole feed from there down to its last row, or to the
 * end when `complete` (shorter than a page).
 */
export type ActivityPageInfo = {
  isLive: boolean;
  range?: { start: ActivityCursor | null; complete: boolean } | undefined;
};

type ActivityQueryFilter = {
  types: readonly string[];
  classification?: readonly ActivityClassification[] | undefined;
  showUnreadOnly: boolean;
  actor?: ActivityActorFilter | undefined;
};

type QueryableActivity = {
  actorAction?: string | null;
  classification?: ActivityClassification | null;
  isRead?: boolean | null;
  actorId?: string | null;
};

/**
 * The query's own filters (`buildUserActivitiesPaginatedV2Query`) applied to a stored activity.
 * The actor kind is on the user, so `actorTypeOf` looks it up; an unknown actor matches no kind.
 */
export const matchesActivityQuery = (
  activity: QueryableActivity,
  { types, classification, showUnreadOnly, actor }: ActivityQueryFilter,
  actorTypeOf: (userId: string) => string | undefined,
): boolean => {
  if (types.length > 0 && !types.includes(activity.actorAction ?? '')) return false;
  if (
    classification &&
    classification.length > 0 &&
    !classification.some(c => c === activity.classification)
  ) {
    return false;
  }
  if (showUnreadOnly && activity.isRead !== false) return false;
  if (actor?.id) return activity.actorId === actor.id;
  if (actor?.types && actor.types.length > 0) {
    const kind = actorTypeOf(activity.actorId ?? '');
    return actor.types.some(t => t === kind);
  }
  return true;
};
