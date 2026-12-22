import { describe, expect, it, vi } from 'vitest';
import { pollRunUntilSettled } from './pollRunUntilSettled';

/** A clock that moves only when the poll sleeps. */
function clock(): {
  now: () => number;
  sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;
  waits: number[];
} {
  let t = 0;
  const waits: number[] = [];
  return {
    now: (): number => t,
    sleep: vi.fn((ms: number) => {
      waits.push(ms);
      t += ms;
      return Promise.resolve();
    }),
    waits,
  };
}

describe('pollRunUntilSettled', () => {
  it('reads the run until it leaves pending/running, retrying a failed read', async () => {
    const c = clock();
    const statuses = ['pending', 'running', 'throw', 'completed'];
    const status = vi.fn(() => {
      const s = statuses.shift()!;
      return s === 'throw' ? Promise.reject(new Error('502')) : Promise.resolve(s);
    });
    expect(
      await pollRunUntilSettled({ status, watching: () => true, hidden: () => false, ...c }),
    ).toBe('settled');
    expect(status).toHaveBeenCalledTimes(4);
    expect(c.waits).toEqual([2_000, 2_000, 2_000, 2_000]);
  });

  it('stops without settling once the app is no longer watching', async () => {
    let watching = true;
    const status = vi.fn(() => {
      watching = false;
      return Promise.resolve('running');
    });
    expect(
      await pollRunUntilSettled({
        status,
        watching: () => watching,
        hidden: () => false,
        ...clock(),
      }),
    ).toBe('stopped');
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('backs off after the first minute and gives up after 30 so the caller reconciles instead of spinning', async () => {
    const c = clock();
    const status = vi.fn(() => Promise.resolve('running'));
    expect(
      await pollRunUntilSettled({ status, watching: () => true, hidden: () => false, ...c }),
    ).toBe('gave-up');
    expect(c.waits.slice(0, 30).every(ms => ms === 2_000)).toBe(true);
    expect(c.waits.slice(30).every(ms => ms === 15_000)).toBe(true);
    expect(status).toHaveBeenCalledTimes(30 + 116);
  });

  it('reads nothing while the page is hidden', async () => {
    const c = clock();
    let hidden = true;
    const status = vi.fn(() => Promise.resolve('completed'));
    c.sleep.mockImplementation((ms: number) => {
      c.waits.push(ms);
      if (c.waits.length === 3) hidden = false;
      return Promise.resolve();
    });
    expect(
      await pollRunUntilSettled({
        status,
        watching: () => true,
        hidden: () => hidden,
        now: c.now,
        sleep: c.sleep,
      }),
    ).toBe('settled');
    expect(status).toHaveBeenCalledTimes(1);
    expect(c.waits).toHaveLength(3);
  });
});
