import { useCallback, useMemo, useRef } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import {
  markTabAsReadVia,
  useActivityReadDb,
} from '@/src/features/activity/actions/markActivityAsRead';
import type { ActivityPageInfo } from '@/src/features/activity/domain/activityPaginatedQuery';
import type { ActivityTab } from '@/src/features/activity/domain/activityTypes';
import {
  useActivityScreenModel,
  type ActivityScreenModel,
  type ActivityScreenModelOptions,
  type LocalActivities,
} from '@/src/features/activity/hooks/useActivityScreenModel';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import {
  storeActivityPage,
  useStoredActivities,
} from '@/src/features/chat/v3/local/directory/useActivities';
import { useZero } from '@/src/hooks/useZero';
import { stateMachineActor, type User } from '@/src/machines/appStateMachine';
import { useReportListOpen } from '@/src/observability/logging/hooks/lists/useReportListOpen';
import type { ActivityWithRelated } from '@/src/types/activity';

// An actor's kind, read from the app store when the actor filter asks (no subscription: a kind
// changing does not re-filter until the rows or filters next change, as on the server).
const typesById = new WeakMap<readonly User[], Map<string, string>>();
const actorTypeOf = (id: string): string | undefined => {
  const users = stateMachineActor.getSnapshot().context.users;
  let byId = typesById.get(users);
  if (!byId) {
    byId = new Map(users.map(u => [u.id, u.userType as string]));
    typesById.set(users, byId);
  }
  return byId.get(id);
};

/**
 * The activity feed's model. Under Chat V3 (read once per mount) its rows and unread set are the
 * ones stored in SQLite, every page Zero gives it is written there, and mark-as-read is a queued
 * op. With V3 off it is the V2 model as it was, plus the `lotus_list_open` baseline.
 */
export function useActivities(options: ActivityScreenModelOptions = {}): ActivityScreenModel {
  const isV3 = useChatV3OnMount();
  // `useZero()` returns a new proxy every render; the mark reads the latest when made.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId ?? null;
  const stored = useStoredActivities(isV3, userId, workspaceId);
  const readDb = useActivityReadDb();

  const onPage = useCallback(
    (rows: readonly ActivityWithRelated[], page: ActivityPageInfo): void => {
      if (userId && workspaceId) storeActivityPage({ userId, workspaceId }, rows, page);
    },
    [userId, workspaceId],
  );
  const markTabRead = useCallback(
    (tab: ActivityTab): void => markTabAsReadVia(zeroRef.current, tab, readDb()),
    [readDb],
  );

  const local = useMemo<LocalActivities | undefined>(
    () =>
      isV3
        ? {
            rows: stored?.feed ?? null,
            unread: stored?.unread ?? null,
            onPage,
            markTabRead,
            actorTypeOf,
          }
        : undefined,
    [isV3, markTabRead, onPage, stored],
  );
  const model = useActivityScreenModel({ ...options, local });
  useReportListOpen('activity', model.rowsSource, model.activities.length);
  return model;
}
