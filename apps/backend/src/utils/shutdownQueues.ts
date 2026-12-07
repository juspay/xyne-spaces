/** Process-local Bull inventory. Never globally pause a queue shared by replicas. */
type Queue = {
  pause(local?: boolean, skipActive?: boolean): Promise<unknown>;
  close(): Promise<unknown>;
  on(event: 'close', listener: () => void): unknown;
};
const queues = new Set<Queue>();
let draining = false;
const intakeStops: Promise<unknown>[] = [];
function stopIntake(queue: Queue): void {
  const task = queue.pause(true, true);
  intakeStops.push(task);
  void task.catch(() => undefined);
}
export function beginQueueDrain(): void {
  if (draining) return;
  draining = true;
  queues.forEach(stopIntake);
}
let drainPromise: Promise<void> | undefined;
const stopHooks: Array<() => Promise<void>> = [];
const afterDrainHooks: Array<() => Promise<void>> = [];
export function registerShutdownHooks(stop: () => Promise<void>, afterDrain?: () => Promise<void>): void {
  stopHooks.push(stop);
  if (afterDrain) afterDrainHooks.push(afterDrain);
}

export function registerShutdownQueue<T extends Queue>(queue: T): T {
  queues.add(queue);
  queue.on('close', () => queues.delete(queue));
  if (draining) {
    // Lazy producers may still be created by admitted work; never start a new
    // consumer during drain. Any pause failure is observed by drainQueues.
    stopIntake(queue);
  }
  return queue;
}

async function all(tasks: Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failures.length) throw new Error(`Queue shutdown failed: ${failures.map(r => String(r.reason)).join('; ')}`);
}

export function drainQueues(): Promise<void> {
  beginQueueDrain();
  return drainPromise ??= performDrain();
}
async function performDrain(): Promise<void> {
  draining = true;
  const stopped = all(stopHooks.map(stop => stop()));
  void stopped.catch(() => undefined);
  await stopped;
  const joined = new Set<Queue>();
  while ([...queues].some(q => !joined.has(q))) {
    const batch = [...queues].filter(q => !joined.has(q));
    // Stop ALL consumers before joining ANY. Keep producers/Redis alive so a
    // finishing job can persist its result and enqueue downstream work.
    await all(intakeStops);
    await all(batch.map(q => q.pause(true, true)));
    await all(batch.map(q => q.pause(true)));
    batch.forEach(q => joined.add(q));
  }
  await stopped;
  await all(afterDrainHooks.map(close => close()));
}

export async function closeQueues(): Promise<void> {
  await all([...queues].map(q => q.close()));
}
