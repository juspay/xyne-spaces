import { metrics } from "@opentelemetry/api";
import { QueueBase } from "bullmq";
import type { Redis } from "ioredis";
import { CONFIG } from "../config.js";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";

const log = createLogger("otel-queues");

const STATES = ["waiting", "active", "delayed", "failed", "completed"] as const;
const SAMPLE_TIMEOUT_MS = 5_000;

type QueueSample = Record<(typeof STATES)[number] | "oldestWaitingSeconds", number> & { queue: string };
interface OpenQueue {
  name: string;
  closing?: unknown;
  client: Promise<Redis>;
  toKey(type: string): string;
}

const openQueues = new Set<OpenQueue>();

const queuePrototype = QueueBase.prototype as unknown as { createScripts?: (this: OpenQueue) => void };
const createScripts = queuePrototype.createScripts;
if (typeof createScripts === "function") {
  queuePrototype.createScripts = function () {
    openQueues.add(this);
    createScripts.call(this);
  };
} else {
  log.warn("[otel] queue metrics are off: this version of BullMQ has no QueueBase.prototype.createScripts");
}

async function sampleQueue(queue: OpenQueue): Promise<QueueSample | null> {
  const client = await queue.client;
  const replies = await client
    .pipeline()
    .llen(queue.toKey("wait"))
    .llen(queue.toKey("paused"))
    .zcard(queue.toKey("prioritized"))
    .llen(queue.toKey("active"))
    .zcard(queue.toKey("delayed"))
    .zcard(queue.toKey("failed"))
    .zcard(queue.toKey("completed"))
    .lindex(queue.toKey("wait"), -1)
    .exec();
  if (!replies || replies.some(([error]) => error)) return null;

  const [wait, paused, prioritized, active, delayed, failed, completed, next] = replies.map(([, value]) => value);
  const addedAt = next ? Number(await client.hget(queue.toKey(String(next)), "timestamp")) || 0 : 0;
  return {
    queue: queue.name,
    waiting: Number(wait) + Number(paused) + Number(prioritized),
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
    else byKey.set(queue.toKey(""), queue);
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
  if (!CONFIG.otelMetricsEnabled || registered) return;
  registered = true;

  const meter = metrics.getMeter(CONFIG.otelServiceName);
  const jobs = meter.createObservableGauge("redis_queue_jobs", {
    description: "Jobs in a BullMQ queue this process has open, by state: waiting, active, delayed, failed or completed",
  });
  const oldestWaiting = meter.createObservableGauge("redis_queue_oldest_waiting_seconds", {
    description: "How long ago the next waiting job of a BullMQ queue was added; 0 when none waits",
  });
  const sampleFailed = meter.createObservableGauge("redis_queue_sample_failed", {
    description: "1 when this process could not read its queues from Redis on the last export, else 0",
  });

  meter.addBatchObservableCallback(
    async (result) => {
      try {
        for (const sample of await sampleWithTimeout()) {
          for (const state of STATES) result.observe(jobs, sample[state], { queue: sample.queue, state });
          result.observe(oldestWaiting, sample.oldestWaitingSeconds, { queue: sample.queue });
        }
        result.observe(sampleFailed, 0);
      } catch (err) {
        result.observe(sampleFailed, 1);
        log.warn(`[otel] queue metrics sample failed: ${errMsg(err)}`);
      }
    },
    [jobs, oldestWaiting, sampleFailed],
  );
}
