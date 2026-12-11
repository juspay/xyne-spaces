/**
 * Clearing the transit session, on sign-out and once a sign-in completes: the saved setup and
 * every workspace's key pair go together.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockClearSnapshot = jest.fn();
const mockClearKeys = jest.fn<() => Promise<void>>();

jest.mock('@/src/services/encryption/bootstrapCache', () => ({
  clearTransitBootstrapSnapshot: () => mockClearSnapshot(),
}));
jest.mock('@/src/services/encryption/transitKeyStores', () => ({
  transitKeyStore: { clear: () => mockClearKeys() },
}));

const { clearTransitSession } =
  require('@/src/services/encryption/transitSession') as typeof import('@/src/services/encryption/transitSession');

beforeEach(() => {
  mockClearSnapshot.mockReset();
  mockClearKeys.mockReset();
  mockClearKeys.mockResolvedValue(undefined);
});

describe('clearTransitSession', () => {
  it('drops the saved setup and every key pair', async () => {
    await clearTransitSession();

    expect(mockClearSnapshot).toHaveBeenCalledTimes(1);
    expect(mockClearKeys).toHaveBeenCalledTimes(1);
  });

  it('drops the saved setup even when the key pairs cannot be deleted, and says so', async () => {
    mockClearKeys.mockRejectedValue(new Error('keystore: Keystore operation failed'));

    await expect(clearTransitSession()).rejects.toThrow('keystore: Keystore operation failed');
    expect(mockClearSnapshot).toHaveBeenCalledTimes(1);
  });
});
