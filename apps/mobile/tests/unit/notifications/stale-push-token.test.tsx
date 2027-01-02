/** The push address of the last member: deleted once at sign-out, tried again if that failed. */
import { beforeEach, expect, it, jest } from '@jest/globals';

const mockDeleteToken = jest.fn<() => Promise<void>>();
let mockStale = false;

jest.mock('@react-native-firebase/messaging', () => () => ({ deleteToken: mockDeleteToken }));
jest.mock('@/src/notifications/config', () => ({ PUSH_TOKEN_STALE_KEY: 'stale' }));
jest.mock('@/src/services/localStorage', () => ({
  getBoolean: () => mockStale,
  deleteKeys: () => {
    mockStale = false;
  },
}));

import { deleteStalePushToken } from '@/src/notifications/platform/pushToken';

beforeEach(() => {
  mockDeleteToken.mockReset();
  mockStale = true;
});

it('deletes it once when sign-out and the next sign-in both ask', async () => {
  mockDeleteToken.mockResolvedValue(undefined);
  await Promise.all([deleteStalePushToken(), deleteStalePushToken()]);
  await deleteStalePushToken();
  expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  expect(mockStale).toBe(false);
});

it('tries again at the next sign-in when the one at sign-out failed offline', async () => {
  mockDeleteToken.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const atSignOut = deleteStalePushToken().catch(() => 'failed');
  await Promise.resolve(); // Under way by the time anyone signs in.
  expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  const atSignIn = deleteStalePushToken();
  expect(await atSignOut).toBe('failed');
  await atSignIn;
  expect(mockDeleteToken).toHaveBeenCalledTimes(2);
  expect(mockStale).toBe(false);
});
