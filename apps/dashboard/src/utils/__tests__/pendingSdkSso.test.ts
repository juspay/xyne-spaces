// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getPendingSdkSso, storePendingSdkSso, takePendingSdkSso } from '../pendingSdkSso';

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe('the consent page a login returns to', () => {
  it.each(['/sdk-sso/authorize?user_code=ABCD-EFGH', '/sdk-sso/app?request=a_b-1'])(
    'is kept once: %s',
    path => {
      storePendingSdkSso(path);
      expect(takePendingSdkSso()).toBe(path);
      expect(takePendingSdkSso()).toBeNull();
    },
  );

  it.each([
    'https://evil.example/',
    '//evil.example',
    '/settings',
    '/sdk-sso/app?request=1&next=//evil',
  ])('is never another address: %s', path => {
    storePendingSdkSso(path);
    expect(getPendingSdkSso()).toBeNull();
  });

  it('is forgotten after five minutes', () => {
    vi.useFakeTimers();
    storePendingSdkSso('/sdk-sso/app?request=1');
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(getPendingSdkSso()).toBeNull();
  });
});
