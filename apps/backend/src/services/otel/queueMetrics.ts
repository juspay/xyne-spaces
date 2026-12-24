import { metrics } from '@opentelemetry/api';
import Bull from 'bull';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

const STATES = ['waiting', 'active', 'delayed', 'failed', 'completed'] as const;
const SAMPLE_TIMEOUT_MS = 5_000;

type QueueSample = Record<(typeof STATES)[number] | 'oldestWaitingSeconds', number> & { queue: string };
type OpenQueue = Bull.Queue & { closing?: unknown };

const openQueues = new Set<OpenQueue>();

const queuePrototype = (Bull as unknown as { prototype: { toKey?: (this: OpenQueue, type: string) => string } }).prototype;
const toKey = queuePrototype.toKey;
if (typeof toKey === 'function') {
  queuePrototype.toKey = function (type) {
    openQueues.add(this);
    return toKey.call(this, type);
  };
} else {
  logger.warn('[OTEL] queue metrics are off: this version of Bull has no Queue.prototype.toKey');
}

async function sampleQueue(queue: OpenQueue): Promise<QueueSample | null> {
  const replies = await queue.client
    .pipeline()
    .llen(queue.toKey('wait'))
    .llen(queue.toKey('paused'))
    .llen(queue.toKey('active'))
    .zcard(queue.toKey('delayed'))
    .zcard(queue.toKey('failed'))
    .zcard(queue.toKey('completed'))
    .lindex(queue.toKey('wait'), -1)
    .exec();
  if (!replies || replies.some(([error]) => error)) return null;

  const [wait, paused, active, delayed, failed, completed, next] = replies.map(([, value]) => value);
  const addedAt = next ? Number(await queue.client.hget(queue.toKey(String(next)), 'timestamp')) || 0 : 0;
  return {
    queue: queue.name,
    waiting: Number(wait) + Number(paused),
    active: Number(active),
    delayed: Number(delayed),
    failed: Number(failed),
    completed: Number(completed),
    oldestWaitingSeconds: addedAt ? Math.max(0, (Date.now() - addedAt) / 1000) : 0,
  };
}

async function sampleOpenQueues(): Promise<QueueSample[]> {
  const byKey = new Map<string, OpenQueue>();
  for (const queue of openQueues) {
    if (queue.closing) openQueues.delete(queue);
    else byKey.set(queue.toKey(''), queue);
  }
  const samples = await Promise.all([...byKey.values()].map((queue) => sampleQueue(queue).catch(() => null)));
  return samples.filter((sample): sample is QueueSample => sample !== null);
}

let running: Promise<QueueSample[]> | null = null;

function sampleWithTimeout(): Promise<QueueSample[]> {
  running ??= sampleOpenQueues().finally(() => (running = null));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no reply from Redis after ${SAMPLE_TIMEOUT_MS} ms`)), SAMPLE_TIMEOUT_MS);
  });
  return Promise.race([running, timeout]).finally(() => clearTimeout(timer));
}

let registered = false;

export function registerQueueMetrics(): void {
  if (!config.otel.metricsEnabled || registered) return;
  registered = true;

  const meter = metrics.getMeter(config.otel.serviceName);
  const jobs = meter.createObservableGauge('redis_queue_jobs', {
    description: 'Jobs in a Bull queue this process has open, by state: waiting, active, delayed, failed or completed',
  });
  const oldestWaiting = meter.createObservableGauge('redis_queue_oldest_waiting_seconds', {
    description: 'How long ago the next waiting job of a Bull queue was added; 0 when none waits',
  });
  const sampleFailed = meter.createObservableGauge('redis_queue_sample_failed', {
    description: '1 when this process could not read its queues from Redis on the last export, else 0',
  });

  meter.addBatchObservableCallback(
    async (result) => {
      try {
        for (const sample of await sampleWithTimeout()) {
          for (const state of STATES) result.observe(jobs, sample[state], { queue: sample.queue, state });
          result.observe(oldestWaiting, sample.oldestWaitingSeconds, { queue: sample.queue });
        }
        result.observe(sampleFailed, 0);
      } catch (error) {
        result.observe(sampleFailed, 1);
        logger.warn('[OTEL] queue metrics sample failed', { message: error instanceof Error ? error.message : String(error) });
      }
    },
    [jobs, oldestWaiting, sampleFailed],
  );
}
