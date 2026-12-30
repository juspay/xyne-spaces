import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_APP_PREVIEWS_KEY, getLiveAppPreviews, setLiveAppPreviews } from './liveAppPreviews';

describe('live app previews preference', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is on when nothing is saved', () => {
    expect(getLiveAppPreviews()).toBe(true);
  });

  it('remembers turning it off and on', () => {
    setLiveAppPreviews(false);
    expect(localStorage.getItem(LIVE_APP_PREVIEWS_KEY)).toBe('false');
    expect(getLiveAppPreviews()).toBe(false);
    setLiveAppPreviews(true);
    expect(getLiveAppPreviews()).toBe(true);
  });

  it('stays on for anything but an explicit off', () => {
    localStorage.setItem(LIVE_APP_PREVIEWS_KEY, 'no');
    expect(getLiveAppPreviews()).toBe(true);
  });

  it('stays on when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(getLiveAppPreviews()).toBe(true);
  });
});
