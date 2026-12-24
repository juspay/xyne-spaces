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

  it('is off by default', () => {
    expect(getLiveAppPreviews()).toBe(false);
  });

  it('remembers turning it on and off', () => {
    setLiveAppPreviews(true);
    expect(localStorage.getItem(LIVE_APP_PREVIEWS_KEY)).toBe('true');
    expect(getLiveAppPreviews()).toBe(true);
    setLiveAppPreviews(false);
    expect(getLiveAppPreviews()).toBe(false);
  });

  it('stays off for anything but an explicit on', () => {
    localStorage.setItem(LIVE_APP_PREVIEWS_KEY, 'yes');
    expect(getLiveAppPreviews()).toBe(false);
  });

  it('stays off when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(getLiveAppPreviews()).toBe(false);
  });
});
