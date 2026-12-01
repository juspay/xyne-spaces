import { api } from '@xyne/shared';
import type { Platform } from '@xyne/shared';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { userActivityService } from '@/services/userActivityService';
import { logger } from '@/utils/logger';

/** The caller's own activity feed (userActivityController before), with the activity aliases applied. */

/** GET /user-activity?cursor=&limit= (limit at most 50, default 20); blacklisted events are left out. */
export const userActivities = controller(api.userActivity.list, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    const { cursor } = input.query;
    const limit = Math.min(parseInt(input.query.limit as string) || 20, 50);
    const aliases = await db.activityAlias.findMany();
    const aliasMap = new Map(aliases.map((a) => [`${a.eventName}|${a.eventCategory}`, a]));
    const blacklistedKeys = aliases.filter((a) => a.isBlacklisted).map((a) => ({ eventName: a.eventName, eventCategory: a.eventCategory }));
    const activities = await db.userActivityEvent.findMany({
      where: {
        userId,
        ...(cursor ? { timestamp: { lt: new Date(cursor) } } : {}),
        ...(blacklistedKeys.length > 0 ? { NOT: blacklistedKeys } : {}),
      },
      orderBy: { timestamp: 'desc' },
      take: limit + 1,
    });
    if (activities.length === 0) return { data: [], pagination: { hasMore: false, nextCursor: null } };

    const hasMore = activities.length > limit;
    const toProcess = hasMore ? activities.slice(0, limit) : activities;
    const resolved = await Promise.all(toProcess.map(async (activity) => userActivityService.resolveActivity(activity)));
    const data = resolved.map((activity) => {
      const alias = aliasMap.get(`${activity.eventName}|${activity.eventCategory}`);
      return {
        id: activity.id,
        userId: activity.userId,
        sessionId: activity.sessionId,
        // Display names (aliased if exists)
        eventName: alias?.aliasEventName || activity.eventName,
        eventCategory: alias?.aliasEventCategory || activity.eventCategory,
        // Original names (for config/lookup)
        originalEventName: activity.eventName,
        originalEventCategory: activity.eventCategory,
        eventLabel: activity.eventLabel,
        url: activity.url,
        triggerType: activity.triggerType,
        contextMetadata: activity.contextMetadata ? (activity.contextMetadata as Record<string, unknown>) : null,
        platform: activity.platform as Platform,
        relatedData: activity.relatedData as unknown,
        timestamp: activity.timestamp.toISOString(),
        hasAlias: !!alias,
        isBlacklisted: false,
      };
    });
    return { data, pagination: { hasMore, nextCursor: hasMore && data.length > 0 ? data[data.length - 1].timestamp : null } };
  } catch (error) {
    logger.error('Error fetching user activities:', error);
    throw new ContractError(500, { error: 'Failed to fetch activities' });
  }
});
