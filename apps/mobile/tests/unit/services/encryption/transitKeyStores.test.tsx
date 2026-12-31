/**
 * The native transit key store: one key pair per workspace through the scoped native methods,
 * the device key on binaries built before them, and a rejection within the time limit when the
 * native module is missing (binaries built before it) or stuck, so encryption setup fails
 * instead of hanging.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { LotusTransitKeyModule } from '@/src/modules/transit-key/NativeTransitKeyModule';

let mockModule: LotusTransitKeyModule | undefined;

jest.mock('@/src/modules/transit-key/NativeTransitKeyModule', () => ({
  get LotusTransitKey() {
    return mockModule;
  },
}));

jest.mock('@/src/utils/logger', () => ({
  Event: { ENCRYPTION_KEY_GENERATED: 'ENCRYPTION_KEY_GENERATED' },
  logger: { info: jest.fn(), warn: jest.fn() },
}));

jest.mock('@xyne/shared', () => ({
  toBase64: (value: Uint8Array) => Buffer.from(value).toString('base64'),
  fromBase64: (value: string) => new Uint8Array(Buffer.from(value, 'base64')),
  isTransitKeyScope: (scope: string) => /^[A-Za-z0-9_-]{1,48}$/.test(scope),
  TransitKeyUnavailableError: class TransitKeyUnavailableError extends Error {
    storage: string;
    constructor(storage: string, reason: string) {
      super(`Transit key unavailable (${storage}): ${reason}`);
      this.storage = storage;
    }
  },
}));

const loadStore = (): typeof import('@/src/services/encryption/transitKeyStores') =>
  require('@/src/services/encryption/transitKeyStores');

const secret = (bytes: number[]): string => Buffer.from(bytes).toString('base64');

function scopedModule(): Required<LotusTransitKeyModule> {
  return {
    getPublicKey: jest.fn<LotusTransitKeyModule['getPublicKey']>(),
    deriveSharedSecret: jest.fn<LotusTransitKeyModule['deriveSharedSecret']>(),
    getScopedPublicKey: jest.fn(async (scope: string) => ({
      publicKey: `BPUB-${scope}`,
      storage: 'strongbox' as const,
    })),
    deriveScopedSharedSecret: jest.fn(async () => secret([7, 8])),
    clearScopedKeys: jest.fn(async () => undefined),
  };
}

beforeEach(() => {
  jest.resetModules();
  mockModule = undefined;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('transitKeyStore', () => {
  it('rejects with TransitKeyModuleMissingError when the module is not in this build', async () => {
    const store = loadStore();
    await expect(store.transitKeyStore.getOrCreate('ws1')).rejects.toBeInstanceOf(
      store.TransitKeyModuleMissingError,
    );
  });

  it('clears nothing, without failing, when the module is not in this build', async () => {
    await expect(loadStore().transitKeyStore.clear()).resolves.toBeUndefined();
  });

  it('rejects when the native key takes longer than the time limit', async () => {
    jest.useFakeTimers();
    mockModule = {
      ...scopedModule(),
      getScopedPublicKey: () => new Promise(() => undefined),
    };

    const result = loadStore().transitKeyStore.getOrCreate('ws1');
    jest.advanceTimersByTime(6000);

    await expect(result).rejects.toThrow('Native transit key timed out');
  });

  it('gives the key pair kept for the workspace and derives with it', async () => {
    const module = scopedModule();
    mockModule = module;

    const pair = await loadStore().transitKeyStore.getOrCreate('ws1');
    const derived = await pair.deriveSharedSecret(new Uint8Array([4, 5]));

    expect(pair.publicKey).toBe('BPUB-ws1');
    expect(module.getScopedPublicKey).toHaveBeenCalledWith('ws1');
    expect(module.deriveScopedSharedSecret).toHaveBeenCalledWith('ws1', secret([4, 5]));
    expect(Array.from(new Uint8Array(derived))).toEqual([7, 8]);
    expect(module.getPublicKey).not.toHaveBeenCalled();
    expect(module.deriveSharedSecret).not.toHaveBeenCalled();
  });

  it('gives each workspace its own key pair', async () => {
    mockModule = scopedModule();
    const store = loadStore().transitKeyStore;

    const [first, second] = await Promise.all([
      store.getOrCreate('ws1'),
      store.getOrCreate('ws-2'),
    ]);

    expect(first.publicKey).toBe('BPUB-ws1');
    expect(second.publicKey).toBe('BPUB-ws-2');
  });

  it('refuses a scope that is not a workspace id, before reaching the module', async () => {
    const module = scopedModule();
    mockModule = module;
    const store = loadStore();

    for (const scope of ['', 'a.b', '../x', 'ws1\n', 'x'.repeat(49)]) {
      await expect(store.transitKeyStore.getOrCreate(scope)).rejects.toThrow(
        'Not a transit key scope',
      );
    }
    expect(module.getScopedPublicKey).not.toHaveBeenCalled();
  });

  it('reads a native rejection as the store and reason', async () => {
    mockModule = {
      ...scopedModule(),
      getScopedPublicKey: async () => {
        throw new Error('keystore: Keystore operation failed');
      },
    };

    await expect(loadStore().transitKeyStore.getOrCreate('ws1')).rejects.toMatchObject({
      storage: 'keystore',
      message: 'Transit key unavailable (keystore): Keystore operation failed',
    });
  });

  it('clears every scoped key pair through the module', async () => {
    const module = scopedModule();
    mockModule = module;

    await loadStore().transitKeyStore.clear();

    expect(module.clearScopedKeys).toHaveBeenCalledTimes(1);
  });

  it('rejects with the native reason when clearing fails', async () => {
    mockModule = {
      ...scopedModule(),
      clearScopedKeys: async () => {
        throw new Error('secure_enclave: Keychain error -25308');
      },
    };

    await expect(loadStore().transitKeyStore.clear()).rejects.toMatchObject({
      storage: 'secure_enclave',
    });
  });

  describe('on a binary built before scoped keys', () => {
    it('gives the device key for every workspace and derives with it', async () => {
      const deriveSharedSecret = jest.fn<(serverPoint: string) => Promise<string>>(async () =>
        secret([1, 2, 3]),
      );
      mockModule = {
        getPublicKey: async () => ({ publicKey: 'BPUB', storage: 'tee' }),
        deriveSharedSecret,
      };
      const store = loadStore().transitKeyStore;

      const pair = await store.getOrCreate('ws1');
      const other = await store.getOrCreate('ws2');
      const derived = await pair.deriveSharedSecret(new Uint8Array([4, 5]));

      expect(pair.publicKey).toBe('BPUB');
      expect(other.publicKey).toBe('BPUB');
      expect(deriveSharedSecret).toHaveBeenCalledWith(secret([4, 5]));
      expect(Array.from(new Uint8Array(derived))).toEqual([1, 2, 3]);
    });

    it('clears nothing, without failing', async () => {
      const getPublicKey = jest.fn<LotusTransitKeyModule['getPublicKey']>();
      mockModule = {
        getPublicKey,
        deriveSharedSecret: jest.fn<LotusTransitKeyModule['deriveSharedSecret']>(),
      };

      await expect(loadStore().transitKeyStore.clear()).resolves.toBeUndefined();
      expect(getPublicKey).not.toHaveBeenCalled();
    });
  });
});
