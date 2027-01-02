/**
 * The encryption setup snapshot in MMKV: kept for one user and workspace, ignored for any
 * other or when unreadable, and removed on sign-out, on sign-in and when cleared for its scope.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockStore = new Map<string, string>();

jest.mock('@/src/services/localStorage', () => ({
  lotusStorage: {
    getString: (key: string) => mockStore.get(key),
    set: (key: string, value: string) => mockStore.set(key, value),
    remove: (key: string) => mockStore.delete(key),
  },
}));

const {
  transitBootstrapCache,
  clearTransitBootstrapSnapshot,
  loadTransitSnapshotForWorkspace,
  rememberEncryptionOn,
  isEncryptionTurnedOff,
  acceptEncryptionOff,
} =
  require('@/src/services/encryption/bootstrapCache') as typeof import('@/src/services/encryption/bootstrapCache');

const SCOPE = '["ws1","u1"]';
const SNAPSHOT = {
  publicKey: 'BPUB',
  config: {
    encryptedFields: {},
    clientEncryptionEnabled: true,
    apiClientEncryptionEnabled: true,
    fileChunkSize: 0,
  },
  serverKeys: { current: 1, keys: [{ version: 1, publicKey: 'SPUB' }] },
  manifestRaw: 'ENC:v1|tk-1|AAAA',
};

beforeEach(() => mockStore.clear());

describe('transitBootstrapCache', () => {
  it('returns the snapshot saved for the same scope', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    expect(transitBootstrapCache.load(SCOPE)).toEqual(SNAPSHOT);
  });

  it('returns nothing for another user or workspace', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    expect(transitBootstrapCache.load('["ws2","u1"]')).toBeNull();
    expect(transitBootstrapCache.load('["ws1","u2"]')).toBeNull();
  });

  it('returns nothing for an unreadable entry', () => {
    mockStore.set('transit-bootstrap:v1', '{not json');
    expect(transitBootstrapCache.load(SCOPE)).toBeNull();
    mockStore.set('transit-bootstrap:v1', JSON.stringify({ scopeKey: SCOPE }));
    expect(transitBootstrapCache.load(SCOPE)).toBeNull();
  });

  it('is gone after sign-out', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    clearTransitBootstrapSnapshot();
    expect(transitBootstrapCache.load(SCOPE)).toBeNull();
  });

  it('is gone once cleared for its scope, and kept when cleared for another', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    transitBootstrapCache.clear('["ws2","u1"]');
    expect(transitBootstrapCache.load(SCOPE)).toEqual(SNAPSHOT);
    transitBootstrapCache.clear(SCOPE);
    expect(transitBootstrapCache.load(SCOPE)).toBeNull();
  });
});

describe('loadTransitSnapshotForWorkspace', () => {
  it('returns the saved setup for its workspace, whoever the user', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    expect(loadTransitSnapshotForWorkspace('ws1')).toEqual(SNAPSHOT);
  });

  it('returns nothing for another workspace, after sign-out, or for an unreadable entry', () => {
    transitBootstrapCache.save(SCOPE, SNAPSHOT);
    expect(loadTransitSnapshotForWorkspace('ws2')).toBeNull();
    mockStore.set('transit-bootstrap:v1', JSON.stringify({ scopeKey: '{bad', snapshot: SNAPSHOT }));
    expect(loadTransitSnapshotForWorkspace('ws1')).toBeNull();
    clearTransitBootstrapSnapshot();
    expect(loadTransitSnapshotForWorkspace('ws1')).toBeNull();
  });
});

describe('encryption turned off by the server', () => {
  const on = { clientEncryptionEnabled: true, apiClientEncryptionEnabled: true };
  const off = { clientEncryptionEnabled: false, apiClientEncryptionEnabled: false };

  it('is noticed only in a workspace that had it on, also after sign-out', () => {
    expect(isEncryptionTurnedOff('ws1', off)).toBe(false);
    rememberEncryptionOn('ws1', on);
    rememberEncryptionOn('ws1', off);
    clearTransitBootstrapSnapshot();
    expect(isEncryptionTurnedOff('ws1', off)).toBe(true);
    expect(isEncryptionTurnedOff('ws1', { ...on, apiClientEncryptionEnabled: false })).toBe(true);
    expect(isEncryptionTurnedOff('ws1', on)).toBe(false);
    expect(isEncryptionTurnedOff('ws2', off)).toBe(false);
  });

  it('is not reported again once the member agreed', () => {
    rememberEncryptionOn('ws1', on);
    acceptEncryptionOff('ws1');
    expect(isEncryptionTurnedOff('ws1', off)).toBe(false);
  });
});
