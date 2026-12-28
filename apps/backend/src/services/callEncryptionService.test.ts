const KEY_V1 = Buffer.alloc(32, 1).toString('base64');
const KEY_V2 = Buffer.alloc(32, 2).toString('base64');

const livekit = {
  e2eeMasterKey: KEY_V2,
  e2eeMasterKeyVersion: 2,
  e2eePreviousMasterKeys: { '1': KEY_V1 } as Record<string, string>,
  e2eeKeySource: 'derived' as 'derived' | 'encryption-service',
};

const generateKey = jest.fn();
const transformResponse = jest.fn();


jest.mock('@/config/env', () => ({ config: { livekit } }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ generateKey, transformResponse }) }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', ENDED: 'ENDED', CANCELLED: 'CANCELLED' },
  CallType: { AUDIO: 'AUDIO', VIDEO: 'VIDEO', HEADLESS: 'HEADLESS' },
}));

import { generateKeyPairSync } from 'crypto';
import { callEncryptionService, SERVICE_KEY_VERSION } from './callEncryptionService';

/** A signed-in user's access token. */
const user = 'jwt';
const row = (status: string, e2ee?: Record<string, boolean | number>) => ({
  id: 'call-1',
  externalId: 'room-1',
  workspaceId: 'ws-1',
  status,
  metadata: e2ee ? { e2ee } : {},
});
const keyAt = (version: number) => callEncryptionService.deriveKey('room-1', version).toString('base64');
const noPin = jest.fn(async () => null);

afterEach(() => {
  livekit.e2eeKeySource = 'derived';
  jest.clearAllMocks();
});

describe('callEncryptionService key ring', () => {
  it('derives a stable key per room and version', () => {
    const a = callEncryptionService.deriveKey('room-1', 2);
    expect(a.length).toBe(32);
    expect(callEncryptionService.deriveKey('room-1', 2).equals(a)).toBe(true);
    expect(callEncryptionService.deriveKey('room-2', 2).equals(a)).toBe(false);
    expect(callEncryptionService.deriveKey('room-1', 1).equals(a)).toBe(false);
  });

  it('refuses a version that is no longer in the ring', () => {
    expect(() => callEncryptionService.deriveKey('room-1', 3)).toThrow(/version 3/);
  });

  it('pins the current version at activation and keeps an earlier pin', () => {
    expect(callEncryptionService.stateAtActivation({ enabled: true })).toEqual({ enabled: true, keyVersion: 2 });
    const pinned = { enabled: true, keyVersion: 1 };
    expect(callEncryptionService.stateAtActivation(pinned)).toBe(pinned);
    expect(callEncryptionService.stateAtActivation(undefined)).toBeUndefined();
    expect(callEncryptionService.stateForNewCall({ callType: 'VIDEO' as never })).toEqual({ enabled: true });
    expect(callEncryptionService.stateForNewCall({ callType: 'HEADLESS' as never })).toBeUndefined();
  });

  it('encrypts a HEADLESS recording only for a client that joins encrypted, with keys from the encryption service', () => {
    const headless = (clientSupportsEncryption?: boolean) =>
      callEncryptionService.stateForNewCall({ callType: 'HEADLESS' as never, ...(clientSupportsEncryption !== undefined && { clientSupportsEncryption }) });
    try {
      expect(headless(true)).toBeUndefined();
      livekit.e2eeKeySource = 'encryption-service';
      expect(headless(true)).toEqual({ enabled: true });
      // Older recorders publish plaintext: they keep unencrypted recordings.
      expect(headless(false)).toBeUndefined();
      expect(headless()).toBeUndefined();
    } finally {
      livekit.e2eeKeySource = 'derived';
    }
  });

  it('hands an activated row its pinned version and a new call the current one', async () => {
    await expect(callEncryptionService.credentialsForState(row('PENDING'), { enabled: true }, user)).resolves.toEqual({ key: keyAt(2) });
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, user)).resolves.toEqual({ key: keyAt(1) });
    await expect(callEncryptionService.credentialsForJoin(row('ENDED', { enabled: true, keyVersion: 2 }), noPin, user)).resolves.toEqual({ key: keyAt(2) });
  });

  it('treats an activated row without a version as version 1', async () => {
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true }), noPin, user)).resolves.toEqual({ key: keyAt(1) });
  });

  it('returns nothing for unencrypted calls', async () => {
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE'), noPin, user)).resolves.toBeUndefined();
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: false }), noPin, user)).resolves.toBeUndefined();
    expect(callEncryptionService.isCallEncrypted(row('ACTIVE', { enabled: true }))).toBe(true);
    expect(callEncryptionService.isCallEncrypted(row('ACTIVE'))).toBe(false);
  });
});

describe('callEncryptionService.credentialsForJoin', () => {
  it('pins the current version on a row that is not activated yet and uses it', async () => {
    const pin = jest.fn(async (_callId: string, version: number) => version);
    await expect(callEncryptionService.credentialsForJoin(row('SCHEDULED', { enabled: true }), pin, user)).resolves.toEqual({ key: keyAt(2) });
    await expect(callEncryptionService.credentialsForJoin(row('PENDING', { enabled: true }), pin, user)).resolves.toEqual({ key: keyAt(2) });
    expect(pin).toHaveBeenCalledWith('call-1', 2);
  });

  it('uses the version already stored when another join pinned first', async () => {
    const pin = jest.fn(async () => 1);
    await expect(callEncryptionService.credentialsForJoin(row('SCHEDULED', { enabled: true }), pin, user)).resolves.toEqual({ key: keyAt(1) });
  });

  it('does not write for pinned, activated or unencrypted rows', async () => {
    const pin = jest.fn(async () => 2);
    await expect(callEncryptionService.credentialsForJoin(row('SCHEDULED', { enabled: true, keyVersion: 1 }), pin, user)).resolves.toEqual({ key: keyAt(1) });
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true }), pin, user)).resolves.toEqual({ key: keyAt(1) });
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE'), pin, user)).resolves.toBeUndefined();
    expect(pin).not.toHaveBeenCalled();
  });
});

describe('callEncryptionService with keys from the encryption service', () => {
  beforeEach(() => {
    livekit.e2eeKeySource = 'encryption-service';
    generateKey.mockResolvedValue({ wrappedKey: 'ENC:v1|dek-1|wrapped' });
    transformResponse.mockResolvedValue({ body: { encryptedKey: 'ENC:v1|tk-1|abc' } });
  });

  it('pins the service version at activation and on a first join', async () => {
    expect(callEncryptionService.stateAtActivation({ enabled: true })).toEqual({ enabled: true, keyVersion: SERVICE_KEY_VERSION });
    const pin = jest.fn(async (_callId: string, version: number) => version);
    await expect(callEncryptionService.credentialsForJoin(row('SCHEDULED', { enabled: true }), pin, user)).resolves.toEqual({
      encryptedKey: 'ENC:v1|tk-1|abc',
    });
    expect(pin).toHaveBeenCalledWith('call-1', SERVICE_KEY_VERSION);
  });

  it("generates the call key by room name and workspace, then re-encrypts it to the user's session key", async () => {
    await callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION }), noPin, user);
    expect(generateKey).toHaveBeenCalledWith({ keyType: 'CALL', workspaceId: 'ws-1', keyValue: 'room-1' });
    // The access token only: the service uses the session's registered key, never one sent with the request.
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { authToken: 'jwt' }, 'ws-1');
  });

  it('fails the join when the key comes back still under the DEK (API client encryption off)', async () => {
    transformResponse.mockResolvedValue({ body: { encryptedKey: 'ENC:v1|dek-1|wrapped' } });
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION }), noPin, user)).rejects.toThrow(/re-encrypted/);
  });

  it('refuses a service key to anyone but a signed-in user or the agent (guests, for now)', async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin)).rejects.toThrow(/signed-in recipient/);
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, '')).rejects.toThrow(/signed-in recipient/);
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('keeps calls pinned to a derived version on the derived key during the cutover', async () => {
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, user)).resolves.toEqual({ key: keyAt(1) });
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('fails the join when the service cannot generate the key', async () => {
    generateKey.mockRejectedValue(new Error('unavailable'));
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION }), noPin, user)).rejects.toThrow('unavailable');
  });
});

describe('callEncryptionService.isUsableAgentPublicKey', () => {
  it('accepts a raw 32-byte X25519 key', () => {
    const { x } = generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' });
    expect(callEncryptionService.isUsableAgentPublicKey(Buffer.from(x as string, 'base64url').toString('base64'))).toBe(true);
  });

  it('rejects small-order points, which force an all-zero shared secret, and keys of another length', () => {
    const zeroPoint = Buffer.alloc(32);
    const onePoint = Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]);
    for (const bad of [zeroPoint, onePoint, Buffer.alloc(31, 9)]) {
      expect(callEncryptionService.isUsableAgentPublicKey(bad.toString('base64'))).toBe(false);
    }
  });
});
