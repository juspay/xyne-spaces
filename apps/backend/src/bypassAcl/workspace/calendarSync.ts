import { asSystem, inWorkspace, type TableName } from '../base';
import { type CalendarCredentials } from '@/services/calendarTokenRefresh';
import { type CalendarSyncTimeRange } from '@/services/calendarCallStore.utils';
import { storeGCalEventsAsCallsForUser, type GCalEvent } from '@/services/googleCalendarCallStore';
import { storeMsCalEventsAsCallsForUser, type MSCalEvent } from '@/services/microsoftCalendarCallStore';
import { reconcileXyneCallLinks } from '@/services/xyneCallLinkInjector';

type CalendarStoreOptions = { isFullSync?: boolean; timeRange?: CalendarSyncTimeRange; skipCancelRemoved?: boolean };

/**
 * A scope for the calendar owner's workspace. It is read from the owner's user row, so it can differ from the
 * workspace of the source the sync job is for: the crossing is deliberate, hence the asSystem around it.
 */
function inOwnerWorkspace<T>(tables: TableName[], reason: string, scope: { userId: string; workspaceId: string }, fn: () => Promise<T>): Promise<T> {
  return asSystem(tables, "calendar sync: crosses workspaces on purpose, the owner's workspace may not be the source's", () =>
    inWorkspace(tables, reason, scope, fn),
  );
}

/**
 * Relocated from queues/googleCalendarSyncQueue.ts. The sync worker has no ambient context, so the
 * Xyne call-link reconcile opens one for the calendar owner's workspace.
 */
export function reconcileGoogleCalendarCallLinks(
  userId: string,
  workspaceId: string,
  events: GCalEvent[],
  credentials: CalendarCredentials,
  userEmail: string,
): Promise<GCalEvent[]> {
  return inOwnerWorkspace(
    ['Call', 'Channel', 'ChannelParticipant'],
    'calendar sync worker has no ambient context; reconciles Xyne call links for the calendar owner\'s workspace',
    { userId, workspaceId },
    () => reconcileXyneCallLinks(events, credentials, userEmail, workspaceId),
  );
}

/**
 * Relocated from queues/googleCalendarSyncQueue.ts. The sync worker has no ambient context, so
 * storing the owner's calendar events as calls opens one for the owner's workspace.
 */
export function storeGoogleCalendarEventsAsCalls(
  userId: string,
  workspaceId: string,
  events: GCalEvent[],
  userEmail: string,
  options: CalendarStoreOptions,
): Promise<void> {
  return inOwnerWorkspace(
    ['Call'],
    'calendar sync worker has no ambient context; stores the owner\'s Google events as calls in their workspace',
    { userId, workspaceId },
    () => storeGCalEventsAsCallsForUser(events, userId, userEmail, workspaceId, options),
  );
}

/**
 * Relocated from queues/googleCalendarSyncQueue.ts (incremental sync): reconcile call links, then
 * store the changed events, both inside one scope for the owner's workspace.
 */
export function reconcileAndStoreGoogleCalendarChanges(
  userId: string,
  workspaceId: string,
  events: GCalEvent[],
  credentials: CalendarCredentials,
  userEmail: string,
): Promise<void> {
  return inOwnerWorkspace(
    ['Call', 'Channel', 'ChannelParticipant'],
    'calendar sync worker has no ambient context; reconciles and stores changed Google events in the owner\'s workspace',
    { userId, workspaceId },
    async () => {
      const reconciledEvents = await reconcileXyneCallLinks(events, credentials, userEmail, workspaceId);
      await storeGCalEventsAsCallsForUser(reconciledEvents, userId, userEmail, workspaceId, { isFullSync: false });
    },
  );
}

/**
 * Relocated from queues/microsoftCalendarSyncQueue.ts. The sync worker has no ambient context, so
 * storing the owner's calendar events as calls opens one for the owner's workspace.
 */
export function storeMicrosoftCalendarEventsAsCalls(
  userId: string,
  workspaceId: string,
  events: MSCalEvent[],
  userEmail: string,
  options: CalendarStoreOptions,
): Promise<void> {
  return inOwnerWorkspace(
    ['Call'],
    'calendar sync worker has no ambient context; stores the owner\'s Microsoft events as calls in their workspace',
    { userId, workspaceId },
    () => storeMsCalEventsAsCallsForUser(events, userId, userEmail, options),
  );
}
