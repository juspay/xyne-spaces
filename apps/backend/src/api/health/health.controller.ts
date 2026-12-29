import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { CommonDatabaseClient } from '@/database/commonClient';
import { ContractError, controller } from '@/framework/api';

/**
 * Health (HealthController before). The public ones answer a status word only: Kubernetes probes,
 * docker health checks and smoke tests call them. `details` (process and deployment facts) needs
 * a login. 503 when the database is down (or, for readiness, not connected yet).
 */

const now = () => new Date().toISOString();
const failed = (error: string, status: number) => new ContractError(status, { success: false, error, timestamp: now() });

// No rate limit on these four: the probes come from Kubernetes, and blocking them would restart healthy pods.

/** GET /health */
export const health = controller(api.health.health, { rateLimit: 'none' }, async (_input, reply) => {
  try {
    const healthy = await DatabaseClient.healthCheck();
    reply.status(healthy ? 200 : 503);
    return { success: true as const, data: { status: healthy ? ('OK' as const) : ('DEGRADED' as const), timestamp: now() }, timestamp: now() };
  } catch {
    throw failed('Health check failed', 500);
  }
});

/** GET /health/details (login): memory, uptime, version, environment, both databases. */
export const healthDetails = controller(api.health.details, { rateLimit: 'none' }, async (_input, reply) => {
  try {
    const memoryUsage = process.memoryUsage();
    const healthy = await DatabaseClient.healthCheck();
    const commonConfigured = CommonDatabaseClient.isConfigured();
    const commonHealthy = await CommonDatabaseClient.healthCheck();
    reply.status(healthy ? 200 : 503);
    return {
      success: true as const,
      data: {
        status: healthy ? ('OK' as const) : ('DEGRADED' as const),
        timestamp: now(),
        uptime: Math.floor(process.uptime()),
        version: process.env.npm_package_version || '1.0.0',
        environment: String(config.env),
        memory: { used: Math.round(memoryUsage.heapUsed / 1024 / 1024), total: Math.round(memoryUsage.heapTotal / 1024 / 1024) },
        database: { status: healthy ? 'connected' : 'disconnected', connected: healthy },
        commonDatabase: { status: !commonConfigured ? 'disabled' : commonHealthy ? 'connected' : 'unavailable', connected: commonHealthy },
      },
      timestamp: now(),
    };
  } catch {
    throw failed('Health check failed', 500);
  }
});

/** GET /health/readiness */
export const readiness = controller(api.health.readiness, { rateLimit: 'none' }, async () => {
  try {
    const ready = (await DatabaseClient.healthCheck()) && DatabaseClient.isConnectionReady();
    if (!ready) throw new ContractError(503, { success: false, error: 'Service not ready', data: { status: 'not_ready' }, timestamp: now() });
    return { success: true as const, data: { status: 'ready' as const }, timestamp: now() };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw failed('Readiness check failed', 503);
  }
});

/** GET /health/liveness: the process answers, so it is alive. */
export const liveness = controller(api.health.liveness, { rateLimit: 'none' }, async () => {
  return { success: true as const, data: { status: 'alive' as const }, timestamp: now() };
});
