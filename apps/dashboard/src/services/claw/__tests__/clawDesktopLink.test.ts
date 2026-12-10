// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../config', () => ({ API_BASE_URL: 'https://spaces.example/api' }));
vi.mock('../../../utils/logger', () => ({ logger: { warn: vi.fn() }, Event: {} }));

import { HttpError } from '../../../../../../packages/xyne-claw-shared/browser/device';
import {
  cancelClawDesktopLink,
  formatLinkCode,
  getClawDesktopLinkState,
  linkClawDesktop,
  restartClawDesktopLink,
  type ClawDesktopLinkClient,
} from '../clawDesktopLink';
import { normalizeLinkCode } from '../../../routes/ClawLinkDeviceScreen/ClawLinkDeviceScreen.utils';

const farFuture = Math.floor(Date.now() / 1000) + 600;

function client(redeem: ClawDesktopLinkClient['redeem']): ClawDesktopLinkClient {
  return {
    request: vi.fn(() =>
      Promise.resolve({ requestId: 'r1', code: 'ABCD-EFGH', expiresAt: farFuture }),
    ),
    redeem: vi.fn(redeem),
  };
}

describe('clawDesktopLink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cancelClawDesktopLink();
    vi.useRealTimers();
  });

  it('shows the code, polls every 2 s and resolves once the browser approves', async () => {
    let approved = false;
    const c = client(() => Promise.resolve(approved ? 'approved' : 'pending'));
    const done = linkClawDesktop(c);
    await vi.advanceTimersByTimeAsync(0);
    expect(getClawDesktopLinkState()).toMatchObject({ step: 'waiting', requestId: 'r1' });
    const [device] = vi.mocked(c.request).mock.calls[0] ?? [];
    expect(device?.label).toBe(`Xyne desktop · ${device?.platform ?? ''}`);
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.redeem).toHaveBeenCalledTimes(1);
    approved = true;
    await vi.advanceTimersByTimeAsync(2000);
    await expect(done).resolves.toBe(true);
    expect(getClawDesktopLinkState()).toEqual({ step: 'idle' });
  });

  it('shares one link between callers, and cancel stops polling', async () => {
    const c = client(() => Promise.resolve('pending'));
    const first = linkClawDesktop(c);
    const second = linkClawDesktop(c);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.request).toHaveBeenCalledTimes(1);
    cancelClawDesktopLink();
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.redeem).not.toHaveBeenCalled();
  });

  it('shows expired when the request is gone, and a new code on restart', async () => {
    const c = client(() => Promise.reject(new HttpError(410, 'link-expired')));
    void linkClawDesktop(c);
    await vi.advanceTimersByTimeAsync(2000);
    expect(getClawDesktopLinkState()).toEqual({ step: 'expired' });
    restartClawDesktopLink();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.request).toHaveBeenCalledTimes(2);
    expect(getClawDesktopLinkState()).toMatchObject({ step: 'waiting' });
  });

  it('formats and reads codes the way the data plane compares them', () => {
    expect(formatLinkCode('abcdefgh')).toBe('ABCD-EFGH');
    expect(formatLinkCode('ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(normalizeLinkCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(normalizeLinkCode('O0IL-1234')).toBe('00111234');
  });
});
