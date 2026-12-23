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

const callRecording = { enabled: true, templateUrl: '', segmentEncryption: false };

jest.mock('@/config/env', () => ({ config: { livekit, callRecording } }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ generateKey, transformResponse }) }));
// @xyne/shared ships ESM that jest's transform ignores — stub the enums used.
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', ENDED: 'ENDED', CANCELLED: 'CANCELLED' },
  CallType: { AUDIO: 'AUDIO', VIDEO: 'VIDEO', HEADLESS: 'HEADLESS' },
}));

import { createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from 'crypto';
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

  it('encrypts a HEADLESS recording only for a client that joins encrypted, when it can be recorded encrypted', () => {
    const headless = (clientSupportsEncryption?: boolean) =>
      callEncryptionService.stateForNewCall({ callType: 'HEADLESS' as never, ...(clientSupportsEncryption !== undefined && { clientSupportsEncryption }) });
    try {
      callRecording.templateUrl = 'https://dashboard.example/recording/template.html';
      callRecording.segmentEncryption = true;
      // Keys the backend derives are never handed to the recording template.
      expect(headless(true)).toBeUndefined();
      livekit.e2eeKeySource = 'encryption-service';
      expect(headless(true)).toEqual({ enabled: true });
      // Older recorders publish plaintext: they keep unencrypted recordings.
      expect(headless(false)).toBeUndefined();
      expect(headless()).toBeUndefined();
      // Without the template or the Xyne egress it could not be recorded.
      callRecording.segmentEncryption = false;
      expect(headless(true)).toBeUndefined();
      callRecording.segmentEncryption = true;
      callRecording.templateUrl = '';
      expect(headless(true)).toBeUndefined();
      // Recording off: nothing has to record it, so it is encrypted.
      callRecording.enabled = false;
      expect(headless(true)).toEqual({ enabled: true });
      expect(headless(false)).toBeUndefined();
    } finally {
      callRecording.enabled = true;
      callRecording.templateUrl = '';
      callRecording.segmentEncryption = false;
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

  it("encrypts the recording egress's key to its pinned recording key, naming only the version", async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.recordingClientCallKey(serviceKeyed, 4)).resolves.toBe('ENC:v1|tk-1|abc');
    expect(generateKey).toHaveBeenCalledWith({ keyType: 'CALL', workspaceId: 'ws-1', keyValue: 'room-1' });
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { proxyClient: { role: 'recording', version: 4 } }, 'ws-1');
    // A key the backend derives (or no encryption) never goes through the service.
    await expect(callEncryptionService.recordingClientCallKey(row('ACTIVE', { enabled: true, keyVersion: 1 }), 4)).resolves.toBeNull();
    await expect(callEncryptionService.recordingClientCallKey(row('ACTIVE'), 4)).resolves.toBeNull();
    transformResponse.mockResolvedValueOnce({ body: { encryptedKey: 'ENC:v1|dek-1|wrapped' } });
    await expect(callEncryptionService.recordingClientCallKey(serviceKeyed, 4)).rejects.toThrow(/re-encrypted/);
  });

  it('records an encrypted call only when it is service-keyed, with the template and the Xyne egress', () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    const derived = row('ACTIVE', { enabled: true, keyVersion: 1 });
    try {
      expect(callEncryptionService.canRecordCall(row('ACTIVE'))).toBe(true);
      callRecording.templateUrl = 'https://dashboard.example/recording/template.html';
      expect(callEncryptionService.canRecordCall(serviceKeyed)).toBe(false);
      callRecording.segmentEncryption = true;
      expect(callEncryptionService.canRecordCall(serviceKeyed)).toBe(true);
      // A key the backend derives is never handed to the recording template.
      expect(callEncryptionService.canRecordCall(derived)).toBe(false);
    } finally {
      callRecording.templateUrl = '';
      callRecording.segmentEncryption = false;
    }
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

  it("encrypts the agent's key to the pinned key version the agent names", async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.credentialsForAgent(serviceKeyed, noPin, 3)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(generateKey).toHaveBeenCalledWith({ keyType: 'CALL', workspaceId: 'ws-1', keyValue: 'room-1' });
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { proxyClient: { role: 'transcription', version: 3 } }, 'ws-1');
  });

  it("encrypts the voice agent's key to its own pinned key, never the transcription agent's", async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.credentialsForVoiceAgent(serviceKeyed, noPin, 2)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { proxyClient: { role: 'voice-agent', version: 2 } }, 'ws-1');
    await expect(callEncryptionService.credentialsForVoiceAgent(serviceKeyed, noPin, undefined)).rejects.toThrow(/voice agent has no transit key/);
    await expect(callEncryptionService.credentialsForVoiceAgent(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, undefined)).resolves.toEqual({ key: keyAt(1) });
    expect(generateKey).toHaveBeenCalledTimes(1);
  });

  it("encrypts the Meet bot's key to its own pinned key (role meet-bot), never an agent's", async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.credentialsForMeetBot(serviceKeyed, noPin, 4)).resolves.toEqual({ encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(transformResponse).toHaveBeenCalledWith({ encryptedKey: 'ENC:v1|dek-1|wrapped' }, { proxyClient: { role: 'meet-bot', version: 4 } }, 'ws-1');
    await expect(callEncryptionService.credentialsForMeetBot(serviceKeyed, noPin, undefined)).rejects.toThrow(/Meet bot has no transit key/);
    await expect(callEncryptionService.credentialsForMeetBot(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, undefined)).resolves.toEqual({ key: keyAt(1) });
    // An unencrypted call has no key to give.
    await expect(callEncryptionService.credentialsForMeetBot(row('ACTIVE', undefined), noPin, 4)).resolves.toBeUndefined();
    // Pinned at creation, so no later write of the carrier's metadata can lose it.
    expect(callEncryptionService.stateForMeetBotCall()).toEqual({ enabled: true, keyVersion: callEncryptionService.currentKeyVersion() });
  });

  it('refuses a service key to an agent with no transit key, before asking the service', async () => {
    await expect(callEncryptionService.credentialsForAgent(row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION }), noPin, undefined)).rejects.toThrow(/no transit key/);
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('fails the agent session when the key is not re-encrypted, and serves derived calls in clear for sealing', async () => {
    transformResponse.mockResolvedValue({ body: { encryptedKey: 'ENC:v1|dek-1|wrapped' } });
    await expect(callEncryptionService.credentialsForAgent(row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION }), noPin, 1)).rejects.toThrow(/re-encrypted/);
    await expect(callEncryptionService.credentialsForAgent(row('ACTIVE', { enabled: true, keyVersion: 1 }), noPin, undefined)).resolves.toEqual({ key: keyAt(1) });
    await expect(callEncryptionService.credentialsForAgent(row('ACTIVE'), noPin, undefined)).resolves.toBeUndefined();
    expect(generateKey).toHaveBeenCalledTimes(1);
  });

  it('refuses a service key to anyone but a signed-in user or the agent (guests, for now)', async () => {
    const serviceKeyed = row('ACTIVE', { enabled: true, keyVersion: SERVICE_KEY_VERSION });
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin)).rejects.toThrow(/signed-in recipient/);
    await expect(callEncryptionService.credentialsForJoin(serviceKeyed, noPin, '')).rejects.toThrow(/signed-in recipient/);
    expect(generateKey).not.toHaveBeenCalled();
    expect(() => callEncryptionService.sealKeyForAgent('room-1', undefined, Buffer.alloc(32, 9).toString('base64'))).toThrow(/derived call key/);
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

describe('callEncryptionService.sealKeyForAgent', () => {
  const CALL_KEY = Buffer.alloc(32, 7).toString('base64');
  // Mirrors the agent's unseal (python-agent/infra/call_session.py).
  const unseal = (roomName: string, agentPrivateKey: KeyObject, sealed: { ephemeralPublicKey: string; nonce: string; ciphertext: string }) => {
    const ephemeral = createPublicKey({
      key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(sealed.ephemeralPublicKey, 'base64').toString('base64url') },
      format: 'jwk',
    });
    const shared = diffieHellman({ privateKey: agentPrivateKey, publicKey: ephemeral });
    const wrapKey = Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('xyne-agent-call-key:v1'), 32));
    const blob = Buffer.from(sealed.ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', wrapKey, Buffer.from(sealed.nonce, 'base64'));
    decipher.setAAD(Buffer.from(roomName, 'utf8'));
    decipher.setAuthTag(blob.subarray(blob.length - 16));
    return Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString('utf8');
  };
  const agentKeys = () => {
    const pair = generateKeyPairSync('x25519');
    const raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
    return { privateKey: pair.privateKey, publicKeyB64: raw };
  };

  it('only the job holding the private key can open it, and only for that room', () => {
    const agent = agentKeys();
    const sealed = callEncryptionService.sealKeyForAgent('room-1', CALL_KEY, agent.publicKeyB64);
    expect(sealed.ciphertext).not.toContain(CALL_KEY);
    expect(unseal('room-1', agent.privateKey, sealed)).toBe(CALL_KEY);
    expect(() => unseal('room-2', agent.privateKey, sealed)).toThrow();
    expect(() => unseal('room-1', agentKeys().privateKey, sealed)).toThrow();
  });

  it('uses a fresh ephemeral key and nonce every time', () => {
    const agent = agentKeys();
    const a = callEncryptionService.sealKeyForAgent('room-1', CALL_KEY, agent.publicKeyB64);
    const b = callEncryptionService.sealKeyForAgent('room-1', CALL_KEY, agent.publicKeyB64);
    expect(a.ephemeralPublicKey).not.toBe(b.ephemeralPublicKey);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it('rejects small-order public keys, which would force an all-zero shared secret', () => {
    const zeroPoint = Buffer.alloc(32).toString('base64');
    const onePoint = Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]).toString('base64');
    for (const weak of [zeroPoint, onePoint]) {
      expect(callEncryptionService.isUsableAgentPublicKey(weak)).toBe(false);
      expect(() => callEncryptionService.sealKeyForAgent('room-1', CALL_KEY, weak)).toThrow();
    }
    expect(callEncryptionService.isUsableAgentPublicKey(agentKeys().publicKeyB64)).toBe(true);
  });

  it('rejects a public key that is not 32 raw bytes', () => {
    expect(() => callEncryptionService.sealKeyForAgent('room-1', CALL_KEY, Buffer.alloc(31).toString('base64'))).toThrow(/32 bytes/);
  });
});
