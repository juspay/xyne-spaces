import { TransitKeyUnavailableError } from '@xyne/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../types/electron';
import { electronTransitKeyStore } from './electronTransitKeyStore';

type TransitKeyApi = NonNullable<ElectronAPI['transitKey']>;

const DEVICE_KEY = new Uint8Array(65).fill(1);
const SCOPED_KEY = new Uint8Array(65).fill(2);
const SERVER_POINT = new Uint8Array(65).fill(4);

function desktopApp(transitKey: TransitKeyApi | undefined): void {
  vi.stubGlobal('window', { electronAPI: { transitKey } });
}

function deviceKeyApi(): TransitKeyApi {
  return {
    getPublicKey: vi.fn(() => Promise.resolve(DEVICE_KEY)),
    deriveSharedSecret: vi.fn(() => Promise.resolve(new Uint8Array(32).fill(7))),
  };
}

function scopedKeyApi(): TransitKeyApi {
  return {
    ...deviceKeyApi(),
    getScopedPublicKey: vi.fn(() => Promise.resolve(SCOPED_KEY)),
    deriveScopedSharedSecret: vi.fn(() => Promise.resolve(new Uint8Array(32).fill(9))),
    clearScopedKeys: vi.fn(() => Promise.resolve()),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('electronTransitKeyStore', () => {
  it("uses the workspace's key", async () => {
    const api = scopedKeyApi();
    desktopApp(api);

    const pair = await electronTransitKeyStore.getOrCreate('workspace-1');
    expect(pair.publicKey).toBe(btoa(String.fromCharCode(...SCOPED_KEY)));
    const secret = await pair.deriveSharedSecret(SERVER_POINT);

    expect(new Uint8Array(secret)).toEqual(new Uint8Array(32).fill(9));
    expect(api.getScopedPublicKey).toHaveBeenCalledWith('workspace-1');
    expect(api.deriveScopedSharedSecret).toHaveBeenCalledWith('workspace-1', SERVER_POINT);
    expect(api.getPublicKey).not.toHaveBeenCalled();
    expect(api.deriveSharedSecret).not.toHaveBeenCalled();
  });

  it('clears every workspace key', async () => {
    const api = scopedKeyApi();
    desktopApp(api);

    await electronTransitKeyStore.clear();
    expect(api.clearScopedKeys).toHaveBeenCalledOnce();
  });

  it('refuses a scope that is not a workspace id before asking the desktop app', async () => {
    const api = scopedKeyApi();
    desktopApp(api);

    await expect(electronTransitKeyStore.getOrCreate('../escape')).rejects.toBeInstanceOf(
      TransitKeyUnavailableError,
    );
    expect(api.getScopedPublicKey).not.toHaveBeenCalled();
  });

  it("turns the main process's failure back into its store and reason", async () => {
    const api = scopedKeyApi();
    api.getScopedPublicKey = vi.fn(() =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'transit-key:get-scoped-public-key': Error: Transit key " +
            'unavailable (tpm): busy',
        ),
      ),
    );
    desktopApp(api);

    const failure = electronTransitKeyStore.getOrCreate('workspace-1');
    await expect(failure).rejects.toBeInstanceOf(TransitKeyUnavailableError);
    await expect(failure).rejects.toMatchObject({ storage: 'tpm' });
  });

  it('rejects when the desktop app holds no transit key', async () => {
    desktopApp(undefined);
    await expect(electronTransitKeyStore.getOrCreate('workspace-1')).rejects.toBeInstanceOf(
      TransitKeyUnavailableError,
    );
  });

  // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
  describe('on a desktop build without scoped keys', () => {
    it("uses the device's key for every workspace", async () => {
      const api = deviceKeyApi();
      desktopApp(api);

      const pair = await electronTransitKeyStore.getOrCreate('workspace-1');
      expect(pair.publicKey).toBe(btoa(String.fromCharCode(...DEVICE_KEY)));
      const secret = await pair.deriveSharedSecret(SERVER_POINT);

      expect(new Uint8Array(secret)).toEqual(new Uint8Array(32).fill(7));
      expect(api.deriveSharedSecret).toHaveBeenCalledWith(SERVER_POINT);
    });

    it('clears nothing', async () => {
      desktopApp(deviceKeyApi());
      await expect(electronTransitKeyStore.clear()).resolves.toBeUndefined();
    });
  });
});
