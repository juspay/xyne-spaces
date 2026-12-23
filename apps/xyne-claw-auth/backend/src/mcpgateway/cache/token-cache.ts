/**
 * Token Cache
 * Redis-based cache for auth tokens with automatic TTL
 */

import { redisService } from "../../redis.js";
import { errMsg } from "../../lib/errors.js";
import { CACHE, TIMEOUTS } from "../config/index.js";
import type { FetchedToken } from "../types/index.js";

const REDIS_OP_TIMEOUT_MS = Number.parseInt(process.env.MCP_GATEWAY_REDIS_TIMEOUT_MS ?? "500", 10);

async function withRedisTimeout<T>(operation: Promise<T>, opName: string): Promise<T> {
  return await Promise.race([
    operation,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`Redis ${opName} timed out after ${REDIS_OP_TIMEOUT_MS}ms`)), REDIS_OP_TIMEOUT_MS);
    }),
  ]);
}

/**
 * Build Redis key for token cache
 */
function buildKey(tenantUniqueId: string, serviceName: string, userEmail: string): string {
  const sanitizedEmail = userEmail.replace(/:/g, "_");
  return `${CACHE.TOKEN_PREFIX}:${tenantUniqueId}:${serviceName}:${sanitizedEmail}`;
}

/** The keys cached for one service, so they can be dropped together. */
function indexKey(tenantUniqueId: string, serviceName: string): string {
  return `${CACHE.TOKEN_INDEX_PREFIX}:${tenantUniqueId}:${serviceName}`;
}

/**
 * Calculate TTL in seconds from expiresAt date
 * If expiry is less than 15 min, use actual expiry; otherwise cap at 15 min
 */
function calculateTTL(expiresAt: Date): number {
  const ttlMs = expiresAt.getTime() - Date.now();
  const ttlSeconds = Math.floor(ttlMs / 1000);

  // Guard against clock skew or bad data
  if (ttlSeconds <= 0 || !Number.isFinite(ttlSeconds)) {
    return 60; // Minimum 60s fallback
  }

  // Cap at MAX_TOKEN_CACHE_TTL (15 min), but use actual expiry if sooner
  return Math.min(ttlSeconds, TIMEOUTS.MAX_TOKEN_CACHE_TTL);
}

/**
 * Store auth token in cache with TTL
 */
export async function setToken(
  tenantUniqueId: string,
  serviceName: string,
  userEmail: string,
  token: string,
  expiresAt: Date
): Promise<void> {
  const key = buildKey(tenantUniqueId, serviceName, userEmail);
  const ttlSeconds = calculateTTL(expiresAt);
  const redis = redisService.getConnection();
  try {
    const index = indexKey(tenantUniqueId, serviceName);
    // No token outlives MAX_TOKEN_CACHE_TTL, so the index is kept that long after the last one.
    const tx = redis.multi().sadd(index, key).expire(index, TIMEOUTS.MAX_TOKEN_CACHE_TTL).setex(key, ttlSeconds, token);
    for (const [err] of (await withRedisTimeout(tx.exec(), "SETEX")) ?? []) if (err) throw err;
  } catch (err) {
    console.warn(`[auth-cache] setToken skipped for ${serviceName}: ${errMsg(err)}`);
  }
}

/**
 * Get cached auth token
 * Returns null if expired or not found
 */
export async function getToken(
  tenantUniqueId: string,
  serviceName: string,
  userEmail: string
): Promise<FetchedToken | null> {
  const key = buildKey(tenantUniqueId, serviceName, userEmail);
  const redis = redisService.getConnection();
  let token: string | null = null;
  try {
    token = await withRedisTimeout(redis.get(key), "GET");
  } catch (err) {
    console.warn(`[auth-cache] getToken fallback miss for ${serviceName}: ${errMsg(err)}`);
    return null;
  }

  if (!token) {
    return null;
  }

  return { authToken: token, fromCache: true };
}

/**
 * Delete cached token
 */
export async function deleteToken(
  tenantUniqueId: string,
  serviceName: string,
  userEmail: string
): Promise<void> {
  const key = buildKey(tenantUniqueId, serviceName, userEmail);
  const redis = redisService.getConnection();
  try {
    await withRedisTimeout(redis.del(key), "DEL");
  } catch {
    // Best-effort cache invalidation.
  }
}

/**
 * Invalidate all tokens for a service
 */
export async function invalidateServiceTokens(
  tenantUniqueId: string,
  serviceName: string
): Promise<void> {
  const index = indexKey(tenantUniqueId, serviceName);
  const redis = redisService.getConnection();
  try {
    const keys = await withRedisTimeout(redis.smembers(index), "SMEMBERS");
    await withRedisTimeout(redis.del(index, ...keys), "DEL");
  } catch {
    // Best-effort cache invalidation.
  }
}
