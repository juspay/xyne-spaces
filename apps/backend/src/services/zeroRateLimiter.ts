import { redisService } from './redisService';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';

export async function checkRateLimit(endpoint: string, identifier: string, count = 1): Promise<boolean> {
  try {
    const maxRequests = config.zero.maxRequests;
    const windowSeconds = config.zero.requestWindowSeconds;
    const redis = redisService.getClient();
    const key = `rate:${endpoint}:${identifier}`;

    // Increment by the batch size (count) instead of 1
    const results = await redis.multi().incrby(key, count).expire(key, windowSeconds, 'NX').exec();

    // results[0] contains [error, currentCount] from INCRBY
    const currentCount = results?.[0]?.[1] as number;

    return currentCount <= maxRequests;
  } catch (error) {
    // If Redis is unavailable, log the error and allow the request through
    // This ensures the service remains available even when Redis is down
    logger.warn('[RateLimiter] Redis unavailable, bypassing rate limit check', {
      endpoint,
      identifier,
      error: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}

/** The most items one list in a query's arguments may hold (ids, filter values). */
const MAX_QUERY_LIST_ITEMS = 1000;

/**
 * A query's arguments with every list, nested ones too, cut to its first MAX_QUERY_LIST_ITEMS
 * items. A longer list is logged with its query, field and length, never its items.
 */
export function capQueryLists<T>(args: T, queryName: string, field = 'args'): T {
  if (Array.isArray(args)) {
    if (args.length > MAX_QUERY_LIST_ITEMS) {
      logger.warn('zero_query_list_capped', { query: queryName, field, length: args.length, limit: MAX_QUERY_LIST_ITEMS });
    }
    return args.slice(0, MAX_QUERY_LIST_ITEMS).map(item => capQueryLists(item, queryName, field)) as T;
  }
  if (args === null || typeof args !== 'object') return args;
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [key, capQueryLists(value, queryName, key)]),
  ) as T;
}
