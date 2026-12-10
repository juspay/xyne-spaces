// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronStore = vi.hoisted(() => ({ getOrCreate: vi.fn(), clear: vi.fn() }));
const browserStore = vi.hoisted(() => ({ getOrCreate: vi.fn(), clear: vi.fn() }));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('@xyne/shared', () => ({
  indexedDbTransitKeyStore: browserStore,
  TransitKeyUnavailableError: class TransitKeyUnavailableError extends Error {
    readonly storage: string;
    constructor(storage: string, reason: string) {
      super(`Transit key unavailable (${storage}): ${reason}`);
      this.storage = storage;
    }
  },
}));
vi.mock('./electronTransitKeyStore', () => ({ electronTransitKeyStore: electronStore }));
vi.mock('../utils/logger', () => ({
  logger: log,
  Event: { FRONTEND_ERROR: 'FRONTEND_ERROR' },
}));

const pair = { publicKey: 'BAAA', deriveSharedSecret: vi.fn() };

async function load(desktop: boolean): Promise<typeof import('./transitKeyStore')> {
  vi.resetModules();
  (window as { electronAPI?: unknown }).electronAPI = desktop ? { transitKey: {} } : undefined;
  return import('./transitKeyStore');
}

describe('transitKeyStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    electronStore.getOrCreate.mockResolvedValue(pair);
    electronStore.clear.mockResolvedValue(undefined);
    browserStore.getOrCreate.mockResolvedValue(pair);
    browserStore.clear.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses the IndexedDB store in a browser', async () => {
    const { transitKeyStore } = await load(false);
    expect(await transitKeyStore.getOrCreate('ws1')).toBe(pair);
    expect(browserStore.getOrCreate).toHaveBeenCalledWith('ws1');
    expect(electronStore.getOrCreate).not.toHaveBeenCalled();
  });

  it("passes the workspace to the main process's store and clears it there", async () => {
    const { transitKeyStore } = await load(true);
    expect(await transitKeyStore.getOrCreate('ws2')).toBe(pair);
    expect(electronStore.getOrCreate).toHaveBeenCalledWith('ws2');
    await transitKeyStore.clear();
    expect(electronStore.clear).toHaveBeenCalledTimes(1);
    expect(browserStore.getOrCreate).not.toHaveBeenCalled();
  });

  it("retries the main process's key for the same workspace", async () => {
    vi.useFakeTimers();
    electronStore.getOrCreate.mockRejectedValueOnce(new Error('busy')).mockResolvedValue(pair);
    const { transitKeyStore } = await load(true);
    const result = transitKeyStore.getOrCreate('ws1');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe(pair);
    expect(electronStore.getOrCreate.mock.calls).toEqual([['ws1'], ['ws1']]);
  });

  it('a desktop clear that fails is a key store failure', async () => {
    electronStore.clear.mockRejectedValue(new Error('ipc closed'));
    const { transitKeyStore } = await load(true);
    await expect(transitKeyStore.clear()).rejects.toMatchObject({ storage: 'desktop' });
  });

  it("this page's getOrCreate waits for a clear it started", async () => {
    const order: string[] = [];
    let finishClear: () => void = () => {};
    browserStore.clear.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finishClear = (): void => {
            order.push('cleared');
            resolve();
          };
        }),
    );
    browserStore.getOrCreate.mockImplementation((scope: string) => {
      order.push(`getOrCreate ${scope}`);
      return Promise.resolve(pair);
    });
    const { transitKeyStore, destroyTransitKeys } = await load(false);
    const destroyed = destroyTransitKeys();
    const next = transitKeyStore.getOrCreate('ws1');
    await Promise.resolve();
    expect(order).toEqual([]);
    finishClear();
    await destroyed;
    expect(await next).toBe(pair);
    expect(order).toEqual(['cleared', 'getOrCreate ws1']);
  });

  it('a failed clear is logged, never thrown, and does not block later setups', async () => {
    browserStore.clear.mockRejectedValue(new Error('quota'));
    const { transitKeyStore, destroyTransitKeys } = await load(false);
    await expect(destroyTransitKeys()).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(await transitKeyStore.getOrCreate('ws1')).toBe(pair);
  });

  it('a deletion is announced to other pages, never to the page that made it', async () => {
    const { destroyTransitKeys, onTransitKeysDestroyedElsewhere } = await load(false);
    const otherPage = new BroadcastChannel('xyne-transit-keys');
    const heardElsewhere = new Promise(resolve => otherPage.addEventListener('message', resolve));
    const heardHere = vi.fn();
    const unsubscribe = onTransitKeysDestroyedElsewhere(heardHere);

    await destroyTransitKeys();
    expect(((await heardElsewhere) as MessageEvent).data).toBe('deleted');

    otherPage.postMessage('deleted');
    await vi.waitFor(() => expect(heardHere).toHaveBeenCalledTimes(1));
    unsubscribe();
    otherPage.close();
  });

  it('a failed deletion is not announced', async () => {
    browserStore.clear.mockRejectedValue(new Error('quota'));
    const { destroyTransitKeys } = await load(false);
    const otherPage = new BroadcastChannel('xyne-transit-keys');
    const heard = vi.fn();
    otherPage.addEventListener('message', heard);
    await destroyTransitKeys();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(heard).not.toHaveBeenCalled();
    otherPage.close();
  });
});
