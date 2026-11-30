const generateKey = jest.fn();
const transformResponse = jest.fn();

const callRecording = { templateUrl: '', segmentEncryption: false };

jest.mock('@/config/env', () => ({ config: { callRecording } }));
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
const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
const noPin = jest.fn(async () => null);

beforeEach(() => {
  generateKey.mockResolvedValue({ wrappedKey: 'ENC:v1|dek-1|wrapped' });
  transformResponse.mockResolvedValue({ body: { encryptedKey: 'ENC:v1|tk-1|abc' } });
});

afterEach(() => {
  jest.clearAllMocks();
  callRecording.templateUrl = '';
  callRecording.segmentEncryption = false;
});

describe('call encryption state', () => {
  it('pins the service version at activation and keeps an earlier pin', () => {
    expect(callEncryptionService.stateAtActivation({ enabled: true })).toEqual({ enabled: true, keyVersion: SERVICE_KEY_VERSION });
    const pinned = { enabled: true, keyVersion: SERVICE_KEY_VERSION };
    expect(callEncryptionService.stateAtActivation(pinned)).toBe(pinned);
    expect(callEncryptionService.stateAtActivation(undefined)).toBeUndefined();
    expect(callEncryptionService.stateForNewCall({ callType: 'VIDEO' as never })).toEqual({ enabled: true });
    expect(callEncryptionService.stateForNewCall({ callType: 'HEADLESS' as never })).toBeUndefined();
    expect(callEncryptionService.isCallEncrypted(row('ACTIVE', { enabled: true }))).toBe(true);
    expect(callEncryptionService.isCallEncrypted(row('ACTIVE'))).toBe(false);
  });

  it('encrypts a HEADLESS recording only for a client that joins encrypted, when it can be recorded encrypted', () => {
    const headless = (clientSupportsEncryption?: boolean) =>
      callEncryptionService.stateForNewCall({ callType: 'HEADLESS' as never, ...(clientSupportsEncryption !== undefined && { clientSupportsEncryption }) });
    callRecording.templateUrl = 'https://dashboard.example/recording/template.html';
    callRecording.segmentEncryption = true;
    expect(headless(true)).toEqual({ enabled: true });
    // Older recorders publish plaintext: they keep unencrypted recordings.
    expect(headless(false)).toBeUndefined();
    expect(headless()).toBeUndefined();
    // Without the Xyne egress or the template it could not be recorded.
    callRecording.segmentEncryption = false;
    expect(headless(true)).toBeUndefined();
    callRecording.segmentEncryption = true;
    callRecording.templateUrl = '';
    expect(headless(true)).toBeUndefined();
  });
});

describe('callEncryptionService.credentialsForJoin', () => {
  it("generates the call key by room name and workspace, then re-encrypts it to the user's session key", async () => {
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, user)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(generateKey).toHaveBeenCalledWith({ keyType: 'CALL', workspaceId: 'ws-1', keyValue: 'room-1' });
    // The access token only: the service uses the session's registered key, never one sent with the request.
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { authToken: 'jwt' });
  });

  it('pins the service version on a row that is not activated yet', async () => {
    const pin = jest.fn(async (_callId: string, version: number) => version);
    await expect(callEncryptionService.credentialsForJoin(row('SCHEDULED', { enabled: true }), pin, user)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(pin).toHaveBeenCalledWith('call-1', SERVICE_KEY_VERSION);
    await expect(callEncryptionService.credentialsForState(row('PENDING'), { enabled: true }, user)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
  });

  it('returns nothing for unencrypted calls and pins nothing for them', async () => {
    const pin = jest.fn(async () => SERVICE_KEY_VERSION);
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE'), pin, user)).resolves.toBeUndefined();
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: false }), pin, user)).resolves.toBeUndefined();
    expect(pin).not.toHaveBeenCalled();
  });

  it('refuses calls keyed by the retired backend-derived keys instead of handing out another key', async () => {
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, user)).rejects.toThrow(/retired/);
    await expect(callEncryptionService.credentialsForJoin(row('ACTIVE', { enabled: true }), noPin, user)).rejects.toThrow(/retired/);
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('refuses a key to anyone but a signed-in user (guests and the agent, for now)', async () => {
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin)).rejects.toThrow(/signed-in recipient/);
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, '')).rejects.toThrow(/signed-in recipient/);
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('fails the join when the key comes back still under the DEK (API client encryption off)', async () => {
    transformResponse.mockResolvedValue({ body: { encryptedKey: 'ENC:v1|dek-1|wrapped' } });
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, user)).rejects.toThrow(/re-encrypted/);
  });

  it('fails the join when the service cannot generate the key', async () => {
    generateKey.mockRejectedValue(new Error('unavailable'));
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, user)).rejects.toThrow('unavailable');
  });
});

describe('recording an encrypted call', () => {
  it("encrypts the recording egress's key to its pinned recording key, naming only the version", async () => {
    await expect(callEncryptionService.recordingClientCallKey(serviceKeyed, 4)).resolves.toBe('ENC:v1|tk-1|abc');
    expect(generateKey).toHaveBeenCalledWith({ keyType: 'CALL', workspaceId: 'ws-1', keyValue: 'room-1' });
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { proxyClient: { role: 'recording', version: 4 } });
    await expect(callEncryptionService.recordingClientCallKey(row('ACTIVE', { enabled: true, keyVersion: 1 }), 4)).resolves.toBeNull();
    await expect(callEncryptionService.recordingClientCallKey(row('ACTIVE'), 4)).resolves.toBeNull();
    transformResponse.mockResolvedValueOnce({ body: { encryptedKey: 'ENC:v1|dek-1|wrapped' } });
    await expect(callEncryptionService.recordingClientCallKey(serviceKeyed, 4)).rejects.toThrow(/re-encrypted/);
  });

  it('records an encrypted call only when it is service-keyed, with the template and the Xyne egress', () => {
    expect(callEncryptionService.canRecordCall(row('ACTIVE'))).toBe(true);
    callRecording.templateUrl = 'https://dashboard.example/recording/template.html';
    expect(callEncryptionService.canRecordCall(serviceKeyed)).toBe(false);
    callRecording.segmentEncryption = true;
    expect(callEncryptionService.canRecordCall(serviceKeyed)).toBe(true);
    expect(callEncryptionService.canRecordCall(row('ACTIVE', { enabled: true, keyVersion: 1 }))).toBe(false);
  });
});

describe('callEncryptionService.isUsableAgentPublicKey', () => {
  it('accepts a raw 32-byte X25519 key and rejects small-order points and wrong lengths', () => {
    const pair = generateKeyPairSync('x25519');
    const good = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
    expect(callEncryptionService.isUsableAgentPublicKey(good)).toBe(true);
    expect(callEncryptionService.isUsableAgentPublicKey(Buffer.alloc(32).toString('base64'))).toBe(false);
    expect(callEncryptionService.isUsableAgentPublicKey(Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]).toString('base64'))).toBe(false);
    expect(callEncryptionService.isUsableAgentPublicKey(Buffer.alloc(31).toString('base64'))).toBe(false);
  });
});
