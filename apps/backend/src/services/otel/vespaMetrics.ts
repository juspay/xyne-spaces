import { metrics } from '@opentelemetry/api';
import type { Counter, Meter } from '@opentelemetry/api';
import { config } from '@/config/env';

function getMeter(): Meter {
  return metrics.getMeter(config.otel.serviceName);
}


// Vespa backfill queue gauges
const _registeredQueues = new Set<string>();
export function registerVespaBackfillQueueMetrics(
  queueName: string,
  getStats: () => Promise<{ waiting: number; active: number; completed: number; failed: number; delayed: number; total: number }>
): void {
  if (_registeredQueues.has(queueName)) return;
  _registeredQueues.add(queueName);

  const meter = getMeter();
  const states = ['waiting', 'active', 'completed', 'failed', 'delayed', 'total'] as const;

  for (const state of states) {
    meter.createObservableGauge(`vespa_backfill_queue_${state}`, {
      description: `Vespa backfill queue ${state} job count`,
      unit: '1',
    }).addCallback(async (result) => {
      const stats = await getStats();
      result.observe(stats[state], { queue: queueName });
    });
  }
}

let _accessRefreshFailures: Counter | null = null;
/**
 * Access refreshes (sharing, visibility) that never reached a document: search keeps the old access, which a revoked
 * user still has, until the next change. `stage`: not queued, or failed on its last attempt.
 */
export function recordAccessRefreshFailure(stage: 'enqueue' | 'job', count = 1): void {
  _accessRefreshFailures ??= getMeter().createCounter('vespa_access_refresh_failures_total', {
    description: 'Vespa access refreshes that were not queued or failed on their last attempt',
    unit: '1',
  });
  _accessRefreshFailures.add(count, { stage });
}
