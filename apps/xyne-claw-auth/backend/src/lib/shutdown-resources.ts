/** Process-local lifecycle inventory. Producers stay alive until all consumers join. */
type Consumer = { pause(skipActive?: boolean): Promise<unknown>; close(): Promise<unknown> };
type Producer = { close(): Promise<unknown> };
const consumers = new Set<Consumer>();
const producers = new Set<Producer>();
const timers = new Set<ReturnType<typeof setTimeout>>();
const active = new Set<Promise<unknown>>();
let stopping = false;
let drainPromise: Promise<void> | undefined;
const stopHooks: Array<() => Promise<unknown>> = [];
export function registerStopHook(stop: () => Promise<unknown>): void { stopHooks.push(stop); }
export function trackBackgroundTask<T>(task: Promise<T>): Promise<T> {
  active.add(task);
  void task.finally(() => active.delete(task)).catch(() => undefined);
  return task;
}

export function registerWorker<T extends Consumer>(worker: T): T {
  consumers.add(worker);
  if (stopping) void worker.pause(true).catch(() => undefined);
  return worker;
}
export function registerProducer<T extends Producer>(queue: T): T {
  producers.add(queue);
  return queue;
}
async function all(tasks: Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (errors.length) throw new Error(`Resource shutdown failed: ${errors.map(r => String(r.reason)).join('; ')}`);
}

function schedule(callback: () => unknown, ms: number, repeat: boolean): ReturnType<typeof setTimeout> {
  const invoke = () => {
    if (stopping) return;
    if (!repeat) timers.delete(timer);
    const task = Promise.resolve().then(callback);
    active.add(task);
    // Keep failures visible, without introducing an unhandled finally promise.
    void task.then(() => active.delete(task), error => {
      active.delete(task);
      console.error('[background-task] failed', error);
    });
  };
  const timer = repeat ? setInterval(invoke, ms) : setTimeout(invoke, ms);
  if (stopping) clearTimeout(timer);
  else timers.add(timer);
  return timer;
}
export function managedTimeout(callback: () => unknown, ms: number): ReturnType<typeof setTimeout> {
  return schedule(callback, ms, false);
}
export function managedInterval(callback: () => unknown, ms: number): ReturnType<typeof setInterval> {
  return schedule(callback, ms, true);
}
export function stopBackgroundWork(): Promise<void> {
  return drainPromise ??= performDrain();
}
async function performDrain(): Promise<void> {
  stopping = true;
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  // Local pause only. Stop every worker before awaiting any job or cron.
  await all([...[...consumers].map(w => w.pause(true)), ...stopHooks.map(stop => stop())]);
  // BullMQ pause(false) does NOT wait if already paused. close() joins active
  // processors while their producer queues/DB/Redis remain available.
  const joined = new Set<Consumer>();
  do {
    const batch = [...consumers].filter(worker => !joined.has(worker));
    await all(batch.map(worker => worker.pause(true)));
    await all(batch.map(worker => worker.close()));
    batch.forEach(worker => joined.add(worker));
    await all([...active]);
  } while (active.size || [...consumers].some(worker => !joined.has(worker)));
}
export async function closeBackgroundResources(): Promise<void> {
  await all([...consumers].map(w => w.close()));
  await all([...producers].map(q => q.close()));
}
