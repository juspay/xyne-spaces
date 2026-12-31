import Redis, { RedisOptions } from 'ioredis';
import { installRedisIamAuth, redisTls } from '@xyne/redis-iam';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { retryForever } from '@/utils/retry';

// Valkey IAM auth: every client, including Bull's, connects with a fresh access token
// over verified TLS, whatever username, password and TLS options it was given.
if (config.redis.iamAuth) {
  installRedisIamAuth(Redis, {
    tlsCa: config.redis.tlsCa,
    onTokenError: (error) => logger.error('[redis] failed to fetch IAM access token', { message: error.message }),
  });
  logger.info('[redis] auth: IAM access token (Valkey)');
  if (config.redis.password) logger.warn('[redis] REDIS_PASSWORD is ignored while REDIS_IAM_AUTH=true');
}

/** The TLS part of every Redis client's options, Bull's included; empty without TLS. */
export const redisTlsOptions = config.redis.tls ? { tls: redisTls(config.redis.tlsCa) } : {};

export function getBaseRedisOptions(role: 'default' | 'bullmq' = 'default'): RedisOptions {
  return {
    host: config.redis.host,
    port: config.redis.port,
    ...(config.redis.password && { password: config.redis.password }),
    ...redisTlsOptions,
    lazyConnect: true,
    // BullMQ requires null and manages its own retries.
    maxRetriesPerRequest: role === 'bullmq' ? null : 3,
    retryStrategy: (times: number) => Math.min(times * 200, 5_000),
    enableOfflineQueue: true,
  };
}

export function createRedisClient(name: string, overrides: RedisOptions = {}): Redis {
  const client = new Redis({ ...getBaseRedisOptions(), ...overrides });

  client.on('connect', () => logger.info(`[redis:${name}] connected`));
  client.on('error', (error: Error) =>
    logger.error(`[redis:${name}] connection error`, { message: error.message })
  );
  client.on('reconnecting', (delayMs: number) =>
    logger.warn(`[redis:${name}] reconnecting`, { delayMs })
  );

  return client;
}

export async function connectWithRetryForever(client: Redis, name: string): Promise<void> {
  if (client.status === 'ready' || client.status === 'connecting' || client.status === 'connect') {
    return;
  }
  await retryForever(() => client.connect(), `redis.${name}.connect`);
}
