import { describe, expect, it } from 'vitest';
import { MAX_THUMBNAIL_LOADS, runLimited } from './thumbnailLimiter';

describe('runLimited', () => {
  it('never runs more than the limit at once and runs every task', async () => {
    let running = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const tasks = Array.from({ length: MAX_THUMBNAIL_LOADS + 3 }, (_, index) =>
      runLimited(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise<void>(resolve => releases.push(resolve));
        running -= 1;
        return index;
      }),
    );
    const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
    await flush();
    expect(running).toBe(MAX_THUMBNAIL_LOADS);
    while (releases.length > 0) {
      releases.shift()?.();
      await flush();
    }
    expect(await Promise.all(tasks)).toEqual(tasks.map((_, index) => index));
    expect(peak).toBe(MAX_THUMBNAIL_LOADS);
  });

  it('frees its slot when a task fails', async () => {
    await expect(runLimited(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    const results = await Promise.all(
      Array.from({ length: MAX_THUMBNAIL_LOADS }, (_, index) =>
        runLimited(() => Promise.resolve(index)),
      ),
    );
    expect(results).toHaveLength(MAX_THUMBNAIL_LOADS);
  });
});
