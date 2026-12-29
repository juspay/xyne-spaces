import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerPageAction,
  dropPageActionRequests,
  mayActOnPage,
  pageActionRequests,
} from './pageActionGrants';

const SITE = 'https://bank.example.com';

describe('mayActOnPage', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks once for a run and site, and keeps the answer for both', async () => {
    const calls = [mayActOnPage('run-1', SITE), mayActOnPage('run-1', SITE)];
    expect(pageActionRequests()).toEqual([{ key: `run-1|${SITE}`, site: SITE }]);
    answerPageAction(`run-1|${SITE}`, true);
    expect(await Promise.all(calls)).toEqual(['allowed', 'allowed']);
    expect(pageActionRequests()).toEqual([]);
    expect(await mayActOnPage('run-1', SITE)).toBe('allowed');
  });

  it('asks again for another site and for another run', async () => {
    void mayActOnPage('run-1', 'https://mail.example.com');
    void mayActOnPage('run-2', SITE);
    expect(pageActionRequests().map(request => request.key)).toEqual([
      'run-1|https://mail.example.com',
      `run-2|${SITE}`,
    ]);
    answerPageAction(`run-2|${SITE}`, false);
    expect(await mayActOnPage('run-2', SITE)).toBe('declined');
    await vi.runAllTimersAsync();
  });

  it('gives up waiting before the call does; an answer given later is there for the next call', async () => {
    const call = mayActOnPage('run-3', SITE);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await call).toBe('waiting');
    expect(pageActionRequests()).toHaveLength(1);
    answerPageAction(`run-3|${SITE}`, true);
    expect(await mayActOnPage('run-3', SITE)).toBe('allowed');
  });

  it("a run's questions go away when it ends, and another run's stay", async () => {
    void mayActOnPage('run-5', SITE);
    void mayActOnPage('run-55', SITE);
    dropPageActionRequests('run-5');
    expect(pageActionRequests().map(request => request.key)).toEqual([`run-55|${SITE}`]);
    await vi.runAllTimersAsync();
  });

  it('a question nobody answers goes away', async () => {
    void mayActOnPage('run-4', SITE);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(pageActionRequests()).toEqual([]);
  });
});
