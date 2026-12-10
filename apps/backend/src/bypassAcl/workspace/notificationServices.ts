import type { NotificationType } from '@xyne/shared';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type {
  FilterUsersOptions,
  NotificationContext,
  PrefetchedFilterData,
} from '@/services/notificationFilterService';
import { inWorkspace } from '../base';

// notificationFilterService imports this file, so its readers are loaded lazily.

/** Notification state (channel status, presence, preferences) of every recipient of a channel. */
export function prefetchFilterDataInWorkspace(
  userIds: string[],
  channelId: string,
): Promise<PrefetchedFilterData> {
  return inWorkspace(
    ['ChannelUserStatus', 'UserPresence', 'UserPreference'],
    'notification filter: reads notification state for every recipient, not just the caller',
    currentWorkspaceScope(),
    async () => {
      const { prefetchFilterDataInner } = await import('@/services/notificationFilterService');
      return prefetchFilterDataInner(userIds, channelId);
    },
  );
}

/** Splits a channel notification's candidate recipients into desktop and mobile deliveries. */
export function filterUsersInWorkspace(
  userIds: string[],
  channelId: string,
  isDMChannel: boolean,
  context: NotificationContext,
  options: FilterUsersOptions,
  prefetchedData: PrefetchedFilterData | undefined,
  isGroupDM: boolean,
): Promise<{ desktopUsers: string[]; mobileUsers: string[] }> {
  return inWorkspace(
    ['ChannelUserStatus', 'UserPresence', 'UserPreference'],
    'notification filter: reads notification state for every candidate recipient, not just the caller',
    currentWorkspaceScope(),
    async () => {
      const { filterUsersInner } = await import('@/services/notificationFilterService');
      return filterUsersInner(userIds, channelId, isDMChannel, context, options, prefetchedData, isGroupDM);
    },
  );
}

/** Splits a channel-less notification's candidate recipients into desktop and mobile deliveries. */
export function filterGlobalUsersInWorkspace(
  userIds: string[],
  notificationType: NotificationType,
  context: NotificationContext,
): Promise<{ desktopUsers: string[]; mobileUsers: string[] }> {
  return inWorkspace(
    ['UserPresence', 'UserPreference'],
    'notification filter: reads notification state for every candidate recipient, not just the caller',
    currentWorkspaceScope(),
    async () => {
      const { filterGlobalUsersInner } = await import('@/services/notificationFilterService');
      return filterGlobalUsersInner(userIds, notificationType, context);
    },
  );
}
