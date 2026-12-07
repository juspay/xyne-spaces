import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';

const requireBackend = createRequire(resolve('apps/backend/package.json'));
const requireAuth = createRequire(resolve('apps/xyne-claw-auth/backend/package.json'));
const Bull = requireBackend('bull');
const { Queue, Worker } = requireAuth('bullmq');
function deferred() {
  let resolve!: (value?: any) => void;
  const promise = new Promise<any>(done => { resolve = done; });
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const available = spawnSync('redis-server', ['--version']).status === 0;
describe.skipIf(!available)('real Redis/Bull/BullMQ local shutdown', () => {
  let redis: ChildProcess;
  let exit: Promise<unknown>;
  let connection: { host: string; port: number };
  beforeAll(async () => {
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = (reservation.address() as import('node:net').AddressInfo).port;
    await new Promise<void>(done => reservation.close(() => done()));
    redis = spawn('redis-server', ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no'], { stdio: ['ignore', 'pipe', 'pipe'] });
    exit = once(redis, 'exit');
    let output = '';
    redis.stdout!.on('data', chunk => { output += String(chunk); });
    redis.stderr!.on('data', chunk => { output += String(chunk); });
    for (let n = 0; n < 200 && !output.includes('Ready to accept connections'); n++) await sleep(10);
    expect(output).toContain('Ready to accept connections');
    connection = { host: '127.0.0.1', port };
  });
  afterAll(async () => { redis?.kill('SIGTERM'); await exit; });

  it('Bull joins admitted work without globally pausing the queue or closing downstream producers', async () => {
    vi.resetModules();
    const lifecycle = await import('../../apps/backend/src/utils/shutdownQueues');
    const admitted = deferred();
    const release = deferred();
    const replicated = deferred();
    const queueName = `shutdown-bull-${process.pid}`;
    const local = lifecycle.registerShutdownQueue(new Bull(queueName, { redis: connection }));
    const replica = new Bull(queueName, { redis: connection });
    const output = lifecycle.registerShutdownQueue(new Bull(`${queueName}-output`, { redis: connection }));
    const processed = deferred();
    try {
      void local.process(async () => {
        admitted.resolve();
        await release.promise;
        await output.add({ acknowledged: true });
        processed.resolve();
      });
      await local.add({ id: 1 });
      await admitted.promise;
      let joined = false;
      const drain = lifecycle.drainQueues().then(() => { joined = true; });
      await sleep(50);
      expect(joined).toBe(false);
      expect(await local.isPaused(false)).toBe(false);
      void replica.process(async () => { replicated.resolve(); });
      await replica.add({ id: 2 });
      await replicated.promise;
      release.resolve();
      await processed.promise;
      await drain;
      expect(await output.getWaitingCount()).toBe(1);
      await lifecycle.closeQueues();
    } finally {
      release.resolve();
      await Promise.all([local.close(), replica.close(), output.close()]);
    }
  });

  it('BullMQ keeps producers live until an already-paused worker finishes its result write', async () => {
    vi.resetModules();
    const lifecycle = await import('../../apps/xyne-claw-auth/backend/src/lib/shutdown-resources');
    const admitted = deferred();
    const release = deferred();
    const done = deferred();
    const queueName = `shutdown-bullmq-${process.pid}`;
    const input = lifecycle.registerProducer(new Queue(queueName, { connection }));
    const output = lifecycle.registerProducer(new Queue(`${queueName}-output`, { connection }));
    const worker = lifecycle.registerWorker(new Worker(queueName, async () => {
      admitted.resolve();
      await release.promise;
      await output.add('result', { acknowledged: true });
      done.resolve();
    }, { connection }));
    try {
      await input.add('input', {});
      await admitted.promise;
      let joined = false;
      const drain = lifecycle.stopBackgroundWork().then(() => { joined = true; });
      await sleep(50);
      expect(joined).toBe(false);
      expect(await input.isPaused()).toBe(false);
      release.resolve();
      await done.promise;
      await drain;
      expect(await output.getWaitingCount()).toBe(1);
      await lifecycle.closeBackgroundResources();
    } finally {
      release.resolve();
      await Promise.all([worker.close(), input.close(), output.close()]);
    }
  });
});
