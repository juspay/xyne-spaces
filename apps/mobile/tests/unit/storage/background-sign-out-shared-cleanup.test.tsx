/**
 * A sign-out while the app is in the background leaves the shared App Group store alone (iOS ends
 * an app that holds its lock as it suspends), so the message copies older notification extensions
 * left there would come back at the next import. The sign-out notes the cleanup; the next import,
 * with the app open, deletes them instead, and nothing reads that store until then. Real storage
 * modules over a recording MMKV fake.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

type Fake = {
  id: string;
  config: Record<string, unknown>;
  values: Map<string, string | number | boolean>;
};

const mockStores: Fake[] = [];
const mockKeychain = new Map<string, string>();
const mockSecureStoreCalls: { key: string; options: unknown }[] = [];
let mockAccessGroup: string | undefined;
let mockKeychainLocked = false;

jest.mock('react-native-mmkv', () => ({
  createMMKV: (config: Record<string, unknown>) => {
    const values = new Map<string, string | number | boolean>();
    mockStores.push({ id: String(config['id']), config, values });
    return {
      set: (key: string, value: string | number | boolean) => void values.set(key, value),
      getString: (key: string) => {
        const value = values.get(key);
        return typeof value === 'string' ? value : undefined;
      },
      getBoolean: (key: string) => {
        const value = values.get(key);
        return typeof value === 'boolean' ? value : undefined;
      },
      getNumber: (key: string) => {
        const value = values.get(key);
        return typeof value === 'number' ? value : undefined;
      },
      contains: (key: string) => values.has(key),
      remove: (key: string) => void values.delete(key),
      clearAll: () => values.clear(),
      getAllKeys: () => [...values.keys()],
    };
  },
}));

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItem: (key: string, options?: unknown) => {
    if (mockKeychainLocked) throw new Error('locked');
    mockSecureStoreCalls.push({ key, options });
    return mockKeychain.get(key) ?? null;
  },
  setItem: (key: string, value: string) => {
    if (mockKeychainLocked) throw new Error('locked');
    mockKeychain.set(key, value);
  },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return { extra: mockAccessGroup ? { lotusKeychainAccessGroup: mockAccessGroup } : {} };
    },
  },
}));

jest.mock('expo-file-system', () => {
  class Directory {
    constructor(..._parts: unknown[]) {}
  }
  class File {
    exists = false;
    constructor(..._parts: unknown[]) {}
    delete(): void {}
  }
  return { Directory, File, Paths: { appleSharedContainers: {}, document: new Directory() } };
});

jest.mock('expo', () => ({ reloadAppAsync: jest.fn() }));

const LEGACY_MESSAGES = '@lotus_channel_messages:user-1:c1';
const LEGACY_STATE = 'xyne-state-machine';
const GROUP_KEY = '@notif_v3_group:user-1:notif_channel_c1';
const USER_ID = '@lotus_user_id';
let mockAppState = 'active';

function load(os: 'ios' | 'android') {
  jest.resetModules();
  jest.doMock('react-native', () => ({
    Platform: { OS: os },
    AppState: {
      get currentState() {
        return mockAppState;
      },
    },
  }));
  const instances =
    require('@/src/storage/mmkv/instances') as typeof import('@/src/storage/mmkv/instances');
  const { lotusStorage } =
    require('@/src/storage/mmkv/lotusMmkv') as typeof import('@/src/storage/mmkv/lotusMmkv');
  const { importSharedMmkvCache } =
    require('@/src/storage/mmkv/importSharedCache') as typeof import('@/src/storage/mmkv/importSharedCache');
  const handoff =
    require('@/src/storage/mmkv/lastHandoffOp') as typeof import('@/src/storage/mmkv/lastHandoffOp');
  const cleanup =
    require('@/src/storage/mmkv/sharedCleanup') as typeof import('@/src/storage/mmkv/sharedCleanup');
  return { instances, lotusStorage, importSharedMmkvCache, handoff, cleanup };
}

/** What dropAllUserDatabases does at sign-out (mmkvStorageAdapter.ts). */
function signOut(env: ReturnType<typeof load>): void {
  env.cleanup.noteSignOutSharedCleanup(env.handoff.isSharedStoreReachable());
  for (const key of env.lotusStorage.getAllKeys()) {
    if (key.startsWith('@lotus_channel_messages') || key.startsWith('xyne-state-machine')) {
      env.lotusStorage.remove(key);
    }
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  mockStores.length = 0;
  mockKeychain.clear();
  mockSecureStoreCalls.length = 0;
  mockAccessGroup = 'TEAM.net.juspay.xynespaces';
  mockKeychainLocked = false;
  mockAppState = 'active';
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('sign-out in the background', () => {
  it('cannot reach the shared copies, so notes a cleanup and stops reading them', () => {
    const env = load('ios');
    env.instances.handoffMmkv.set(LEGACY_MESSAGES, 'old messages');
    mockAppState = 'background';

    signOut(env);

    expect(env.instances.handoffMmkv.contains(LEGACY_MESSAGES)).toBe(true);
    expect(env.cleanup.isSharedCleanupDue()).toBe(true);
    mockAppState = 'active';
    expect(env.handoff.shouldUseSharedStoreFallback()).toBe(false);
    expect(env.lotusStorage.getString(LEGACY_MESSAGES)).toBeUndefined();
  });

  it('deletes them at the next import with the app open, instead of bringing them in', () => {
    const env = load('ios');
    env.instances.handoffMmkv.set(LEGACY_MESSAGES, 'old messages');
    env.instances.handoffMmkv.set(LEGACY_STATE, 'old state');
    env.instances.handoffMmkv.set(GROUP_KEY, 'old plain text');
    env.instances.handoffMmkv.set(USER_ID, 'user-2');
    env.lotusStorage.set(GROUP_KEY, 'text kept for a notification');
    mockAppState = 'background';
    signOut(env);
    mockAppState = 'active';

    env.importSharedMmkvCache();

    for (const key of [LEGACY_MESSAGES, LEGACY_STATE, GROUP_KEY]) {
      expect(env.instances.handoffMmkv.contains(key)).toBe(false);
      expect(env.instances.cacheMmkv.contains(key)).toBe(false);
    }
    expect(env.instances.notificationMmkv.contains(GROUP_KEY)).toBe(false);
    // What the extension needs now stays.
    expect(env.instances.handoffMmkv.getString(USER_ID)).toBe('user-2');
    expect(env.cleanup.isSharedCleanupDue()).toBe(false);
    expect(env.handoff.shouldUseSharedStoreFallback()).toBe(true);
  });

  it('waits while the app is not open', () => {
    const env = load('ios');
    env.instances.handoffMmkv.set(LEGACY_MESSAGES, 'old messages');
    mockAppState = 'background';
    signOut(env);

    env.importSharedMmkvCache();

    expect(env.instances.handoffMmkv.contains(LEGACY_MESSAGES)).toBe(true);
    expect(env.cleanup.isSharedCleanupDue()).toBe(true);
  });

  it('is noted on iPhone when the notification store could not be opened, and kept until it can', () => {
    mockKeychainLocked = true;
    const env = load('ios');
    signOut(env);
    expect(env.cleanup.isSharedCleanupDue()).toBe(true);

    env.importSharedMmkvCache();
    expect(env.cleanup.isSharedCleanupDue()).toBe(true);
  });
});

describe('sign-out with the app open', () => {
  it('reaches everything itself, so notes nothing and imports as before', () => {
    const env = load('ios');
    signOut(env);
    expect(env.cleanup.isSharedCleanupDue()).toBe(false);

    env.instances.handoffMmkv.set(LEGACY_MESSAGES, 'written by an old extension');
    env.importSharedMmkvCache();
    expect(env.instances.cacheMmkv.getString(LEGACY_MESSAGES)).toBe('written by an old extension');
  });

  it('notes nothing on Android, whose notification store is always open', () => {
    const env = load('android');
    signOut(env);
    expect(env.cleanup.isSharedCleanupDue()).toBe(false);
  });
});
