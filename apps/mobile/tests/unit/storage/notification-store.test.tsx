/**
 * The store of notification texts and SOS alerts: on iPhone an encrypted store of its own, which
 * the notification extension opens with the same key, and older versions' plain copies moved into
 * it. Elsewhere the handoff store, encrypted already. Real storage modules over a recording MMKV
 * fake; each test loads them fresh for its platform and Keychain.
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

const GROUP_KEY = '@notif_v3_group:user-1:notif_channel_c1';
const SOS_KEY = '@notif_v3_sos_alerts:user-1';

function load(os: 'ios' | 'android') {
  jest.resetModules();
  jest.doMock('react-native', () => ({
    Platform: { OS: os },
    AppState: { currentState: 'active' },
  }));
  const instances =
    require('@/src/storage/mmkv/instances') as typeof import('@/src/storage/mmkv/instances');
  const { lotusStorage } =
    require('@/src/storage/mmkv/lotusMmkv') as typeof import('@/src/storage/mmkv/lotusMmkv');
  const { importSharedMmkvCache } =
    require('@/src/storage/mmkv/importSharedCache') as typeof import('@/src/storage/mmkv/importSharedCache');
  const byId = (id: string): Fake | undefined => mockStores.find(store => store.id === id);
  return { instances, lotusStorage, importSharedMmkvCache, byId };
}

beforeEach(() => {
  // A locked Keychain starts the app's once-a-second retry, which must not keep the test alive.
  jest.useFakeTimers();
  mockStores.length = 0;
  mockKeychain.clear();
  mockSecureStoreCalls.length = 0;
  mockAccessGroup = 'TEAM.net.juspay.xynespaces';
  mockKeychainLocked = false;
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('notification store on iPhone', () => {
  it('is an encrypted store of its own, with a key saved in the shared Keychain group', () => {
    const { instances, byId } = load('ios');

    expect(instances.isSeparateNotificationStore).toBe(true);
    const store = byId('lotus-notifications-encrypted');
    expect(store?.config).toMatchObject({ mode: 'multi-process', encryptionType: 'AES-256' });
    const key = mockKeychain.get('lotus_notification_store_key_v1');
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(store?.config['encryptionKey']).toBe(key);
    expect(
      mockSecureStoreCalls.find(c => c.key === 'lotus_notification_store_key_v1')?.options,
    ).toEqual({
      keychainService: 'net.juspay.xynespaces.notification-store',
      accessGroup: 'TEAM.net.juspay.xynespaces',
      keychainAccessible: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
    });
  });

  it('keeps using the saved key', () => {
    mockKeychain.set('lotus_notification_store_key_v1', 'k'.repeat(32));
    const { byId } = load('ios');
    expect(byId('lotus-notifications-encrypted')?.config['encryptionKey']).toBe('k'.repeat(32));
  });

  it('writes and reads notification texts there, never in the plain shared store', () => {
    const { lotusStorage, byId } = load('ios');

    lotusStorage.set(GROUP_KEY, '{"messages":[]}');
    lotusStorage.set(SOS_KEY, '[]');

    expect(byId('lotus-notifications-encrypted')?.values.get(GROUP_KEY)).toBe('{"messages":[]}');
    expect(lotusStorage.getString(SOS_KEY)).toBe('[]');
    expect(byId('lotus-startup')?.values.has(GROUP_KEY)).toBe(false);
    expect(lotusStorage.getAllKeys()).toEqual(expect.arrayContaining([GROUP_KEY, SOS_KEY]));
  });

  it('moves texts older versions left in the plain shared store, and drops them there', () => {
    const { instances, lotusStorage, importSharedMmkvCache, byId } = load('ios');
    instances.handoffMmkv.set(GROUP_KEY, 'old group');
    instances.handoffMmkv.set(SOS_KEY, 'old sos');
    lotusStorage.set(SOS_KEY, 'newer sos');

    importSharedMmkvCache();

    const store = byId('lotus-notifications-encrypted')!;
    expect(store.values.get(GROUP_KEY)).toBe('old group');
    // What the extension wrote since wins over the old copy.
    expect(store.values.get(SOS_KEY)).toBe('newer sos');
    expect(instances.handoffMmkv.contains(GROUP_KEY)).toBe(false);
    expect(instances.handoffMmkv.contains(SOS_KEY)).toBe(false);
    expect(instances.cacheMmkv.contains(GROUP_KEY)).toBe(false);
  });

  it('removes both copies, as at sign-out', () => {
    const { instances, lotusStorage, byId } = load('ios');
    instances.handoffMmkv.set(GROUP_KEY, 'old');
    lotusStorage.set(GROUP_KEY, 'new');

    lotusStorage.remove(GROUP_KEY);

    expect(byId('lotus-notifications-encrypted')?.values.has(GROUP_KEY)).toBe(false);
    expect(instances.handoffMmkv.contains(GROUP_KEY)).toBe(false);
  });

  it('keeps nothing in the plain store while the Keychain cannot be read', () => {
    mockKeychainLocked = true;
    const { instances, lotusStorage, importSharedMmkvCache, byId } = load('ios');
    instances.handoffMmkv.set(GROUP_KEY, 'old');

    lotusStorage.set(SOS_KEY, 'while locked');
    importSharedMmkvCache();

    expect(instances.isSeparateNotificationStore).toBe(false);
    const temporary = byId('lotus-notifications-temporary');
    expect(temporary?.config['encryptionType']).toBe('AES-256');
    expect(temporary?.values.get(SOS_KEY)).toBe('while locked');
    expect(instances.handoffMmkv.contains(SOS_KEY)).toBe(false);
    // The old copy waits for the real store: never into the app-only cache.
    expect(instances.handoffMmkv.contains(GROUP_KEY)).toBe(true);
    expect(instances.cacheMmkv.contains(GROUP_KEY)).toBe(false);
  });

  it('keeps nothing shared when the build has no Keychain group', () => {
    mockAccessGroup = undefined;
    const { instances, byId } = load('ios');
    expect(instances.isSeparateNotificationStore).toBe(false);
    expect(byId('lotus-notifications-temporary')).toBeDefined();
    expect(mockKeychain.has('lotus_notification_store_key_v1')).toBe(false);
  });
});

describe('notification store on Android', () => {
  it('stays in the handoff store, which is encrypted there', () => {
    const { instances, lotusStorage, importSharedMmkvCache } = load('android');

    expect(instances.notificationMmkv).toBe(instances.handoffMmkv);
    expect(instances.isSeparateNotificationStore).toBe(false);
    lotusStorage.set(GROUP_KEY, 'group');
    importSharedMmkvCache();
    expect(instances.handoffMmkv.getString(GROUP_KEY)).toBe('group');
    expect(mockKeychain.has('lotus_notification_store_key_v1')).toBe(false);
  });
});
