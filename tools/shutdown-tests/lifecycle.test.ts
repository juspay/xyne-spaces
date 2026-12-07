import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
beforeEach(() => vi.resetModules());
afterEach(() => vi.useRealTimers());

describe('Bull process inventory', () => {
  it('locally pauses every consumer before joining and preserves producers until joined', async () => {
    const lifecycle = await import('../../apps/backend/src/utils/shutdownQueues');
    const active = deferred();
    const events: string[] = [];
    for (const name of ['automation', 'media']) {
      lifecycle.registerShutdownQueue({
        on: () => {},
        pause: async (local?: boolean, skip?: boolean) => {
          expect(local).toBe(true);
          events.push(`${name}:${skip ? 'pause' : 'join'}`);
          if (!skip) await active.promise;
        },
        close: async () => { events.push(`${name}:close`); },
      });
    }
    const drain = lifecycle.drainQueues();
    expect(lifecycle.drainQueues()).toBe(drain);
    await tick();
    expect(events.slice(0, 2)).toEqual(['automation:pause', 'media:pause']);
    expect(events.some(event => event.includes('close'))).toBe(false);
    active.resolve();
    await drain;
    await lifecycle.closeQueues();
    expect(events.slice(-2)).toEqual(['automation:close', 'media:close']);
  });

  it('discovers lazy queues and releases leadership only after intake/work have joined', async () => {
    const lifecycle = await import('../../apps/backend/src/utils/shutdownQueues');
    const events: string[] = [];
    lifecycle.registerShutdownHooks(async () => { events.push('stop-children'); }, async () => { events.push('release-leader'); });
    const late = { on: () => {}, pause: async (_?: boolean, skip?: boolean) => { events.push(`lazy:${skip ? 'pause' : 'join'}`); }, close: async () => {} };
    lifecycle.registerShutdownQueue({
      on: () => {}, close: async () => {},
      pause: async (_?: boolean, skip?: boolean) => {
        if (!skip) { lifecycle.registerShutdownQueue(late); events.push('first:done'); }
      },
    });
    await lifecycle.drainQueues();
    expect(events).toContain('lazy:join');
    expect(events.at(-1)).toBe('release-leader');
  });

  it('propagates pause and close failures instead of reporting successful shutdown', async () => {
    const lifecycle = await import('../../apps/backend/src/utils/shutdownQueues');
    lifecycle.registerShutdownQueue({ on: () => {}, pause: async () => { throw new Error('Redis unavailable'); }, close: async () => { throw new Error('close failed'); } });
    await expect(lifecycle.drainQueues()).rejects.toThrow('Redis unavailable');
    await expect(lifecycle.closeQueues()).rejects.toThrow('close failed');
  });
});

describe('BullMQ and managed-background inventory', () => {
  it('uses close to join already-paused workers and keeps producer queues alive', async () => {
    const lifecycle = await import('../../apps/xyne-claw-auth/backend/src/lib/shutdown-resources');
    const active = deferred();
    const events: string[] = [];
    for (const name of ['scheduled', 'eval']) {
      let paused = false;
      lifecycle.registerWorker({
        pause: async (skip?: boolean) => {
          if (paused) return; // Actual BullMQ semantics: a second pause does not join.
          paused = true;
          events.push(`${name}:pause`);
          if (!skip) await active.promise;
        },
        close: async () => { events.push(`${name}:join`); await active.promise; },
      });
    }
    const producer = vi.fn(async () => {});
    lifecycle.registerProducer({ close: producer });
    const drain = lifecycle.stopBackgroundWork();
    expect(lifecycle.stopBackgroundWork()).toBe(drain);
    let finished = false;
    void drain.then(() => { finished = true; });
    await tick();
    expect(events.slice(0, 2)).toEqual(['scheduled:pause', 'eval:pause']);
    expect(finished).toBe(false);
    expect(producer).not.toHaveBeenCalled();
    active.resolve();
    await drain;
    await lifecycle.closeBackgroundResources();
    expect(producer).toHaveBeenCalledOnce();
  });

  it('joins active timer callbacks and suppresses rescheduling during drain', async () => {
    vi.useFakeTimers();
    const lifecycle = await import('../../apps/xyne-claw-auth/backend/src/lib/shutdown-resources');
    const active = deferred();
    const callback = vi.fn(async () => {
      await active.promise;
      lifecycle.managedTimeout(() => { throw new Error('must not run'); }, 1);
    });
    lifecycle.managedInterval(callback, 10);
    await vi.advanceTimersByTimeAsync(10);
    let finished = false;
    const drain = lifecycle.stopBackgroundWork().then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    active.resolve();
    await drain;
    await vi.advanceTimersByTimeAsync(100);
    expect(callback).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('joins consumers created by an admitted background task', async () => {
    const lifecycle = await import('../../apps/xyne-claw-auth/backend/src/lib/shutdown-resources');
    const release = deferred();
    const close = vi.fn(async () => {});
    lifecycle.trackBackgroundTask(release.promise.then(() => {
      lifecycle.registerWorker({ pause: async () => {}, close });
    }));
    const drain = lifecycle.stopBackgroundWork();
    release.resolve();
    await drain;
    expect(close).toHaveBeenCalled();
  });

  it('reports incomplete worker disposal', async () => {
    const lifecycle = await import('../../apps/xyne-claw-auth/backend/src/lib/shutdown-resources');
    lifecycle.registerWorker({ pause: async () => {}, close: async () => { throw new Error('unfinished job'); } });
    await expect(lifecycle.stopBackgroundWork()).rejects.toThrow('unfinished job');
  });
});

for (const service of ['Spaces', 'Claw', 'Auth'] as const) {
  it(`${service} joins an HTTP handler after its peer has disconnected`, async () => {
    const { trackHttpHandler, drainHttpHandlers } = service === 'Spaces' ? await import('../../apps/backend/src/utils/httpWork') : service === 'Claw'
      ? await import('../../apps/xyne-claw/src/http-work')
      : await import('../../apps/xyne-claw-auth/backend/src/http-work');
    const active = deferred();
    const finished = vi.fn();
    const next = vi.fn();
    const handler = trackHttpHandler(async () => { await active.promise; finished(); });
    handler({} as never, { destroyed: true } as never, next);
    let joined = false;
    const drain = drainHttpHandlers().then(() => { joined = true; });
    await tick();
    expect(joined).toBe(false);
    active.resolve();
    await drain;
    expect(finished).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });
}
