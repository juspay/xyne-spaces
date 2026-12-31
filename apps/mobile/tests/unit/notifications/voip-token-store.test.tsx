import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockKeychain = new Map<string, string>();
const mockOptions: unknown[] = [];
const mockDeleteKeys = jest.fn((_keys: readonly string[]) => {});

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'afterFirstUnlockThisDeviceOnly',
  getItem: (key: string) => mockKeychain.get(key) ?? null,
  setItem: (key: string, value: string, options: unknown) => {
    mockOptions.push(options);
    mockKeychain.set(key, value);
  },
}));

jest.mock('@/src/services/localStorage', () => ({
  deleteKeys: (keys: readonly string[]) => mockDeleteKeys(keys),
}));

import { readStoredVoipToken, storeVoipToken } from '@/src/notifications/calls/voipTokenStore';

describe('VoIP token store', () => {
  beforeEach(() => {
    mockKeychain.clear();
    mockOptions.length = 0;
    mockDeleteKeys.mockClear();
  });

  it('keeps the token in the Keychain, this device only', () => {
    storeVoipToken('apns-token');

    expect(readStoredVoipToken()).toBe('apns-token');
    expect(mockOptions).toEqual([{ keychainAccessible: 'afterFirstUnlockThisDeviceOnly' }]);
  });

  it('removes the copy older builds kept in ordinary storage', () => {
    storeVoipToken('apns-token');

    expect(mockDeleteKeys).toHaveBeenCalledWith(['@lotus_voip_token']);
  });

  it('has nothing to give before a token arrived', () => {
    expect(readStoredVoipToken()).toBeNull();
  });
});
