const verify = jest.fn();
const findByExternalId = jest.fn();
const findActiveByCallId = jest.fn();
const recorderKey = jest.fn();
const isCallEncrypted = jest.fn();
const findById = jest.fn();
const findByEgressId = jest.fn();
const sealRecordingStorageKey = jest.fn();
const isServiceKeyed = jest.fn();
const recordingClientCallKey = jest.fn();
const callRecording = { segmentEncryption: true };

jest.mock('livekit-server-sdk', () => ({ TokenVerifier: jest.fn(() => ({ verify })) }));
jest.mock('@/config/env', () => ({
  config: { livekit: { apiKey: 'key', apiSecret: 'secret' }, callRecording },
}));
jest.mock('@/database/repositories', () => ({
  repositories: {
    calls: { findByExternalId, findById },
    callRecordings: { findActiveByCallId, findByEgressId },
  },
}));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: { recorderKey, isCallEncrypted, isServiceKeyed, recordingClientCallKey },
}));
jest.mock('@/services/encryption', () => ({
  getEncryptionProvider: () => ({ sealRecordingStorageKey }),
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));

import type { Request, Response } from 'express';
import { recordingTemplateController } from './recordingTemplateController';

const call = { id: 'call-1', externalId: 'room-1' };

function respondTo(
  handler: (req: Request, res: Response) => Promise<void>,
  body: unknown
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve) => {
    const out = { status: 200, json: undefined as unknown };
    const res = {
      set: () => res,
      status: (code: number) => {
        out.status = code;
        return res;
      },
      json: (value: unknown) => {
        out.json = value;
        resolve(out);
        return res;
      },
    } as unknown as Response;
    void handler({ body } as Request, res);
  });
}

function respond(
  body: unknown
): Promise<{ status: number; json: unknown; headers: Record<string, string> }> {
  return new Promise((resolve) => {
    const out = { status: 200, json: undefined as unknown, headers: {} as Record<string, string> };
    const res = {
      set: (k: string, v: string) => {
        out.headers[k] = v;
        return res;
      },
      status: (code: number) => {
        out.status = code;
        return res;
      },
      json: (value: unknown) => {
        out.json = value;
        resolve(out);
        return res;
      },
    } as unknown as Response;
    void recordingTemplateController.callKey({ body } as Request, res);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  verify.mockResolvedValue({ video: { room: 'room-1', recorder: true, roomJoin: true } });
  findByExternalId.mockResolvedValue(call);
  findActiveByCallId.mockResolvedValue({ id: 'rec-1' });
  recorderKey.mockReturnValue('the-call-key');
});

describe('recording template call key', () => {
  it("releases the call key to egress's recorder token while the call is recording", async () => {
    const res = await respond({ token: 'egress-token' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      success: true,
      roomName: 'room-1',
      credentials: { key: 'the-call-key' },
    });
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(verify).toHaveBeenCalledWith('egress-token');
    expect(findByExternalId).toHaveBeenCalledWith('room-1');
  });

  it('refuses a participant token (no recorder grant) and any token that does not verify', async () => {
    verify.mockResolvedValueOnce({ video: { room: 'room-1', roomJoin: true } });
    expect((await respond({ token: 'participant' })).status).toBe(403);
    verify.mockRejectedValueOnce(new Error('signature verification failed'));
    expect((await respond({ token: 'forged' })).status).toBe(403);
    verify.mockResolvedValueOnce({ video: { recorder: true } });
    expect((await respond({ token: 'no-room' })).status).toBe(403);
    expect(recorderKey).not.toHaveBeenCalled();
  });

  it('releases nothing when the call is not recording, unknown, or keyed only by the encryption service', async () => {
    findActiveByCallId.mockResolvedValueOnce(null);
    expect((await respond({ token: 't' })).status).toBe(404);
    findByExternalId.mockResolvedValueOnce(null);
    expect((await respond({ token: 't' })).status).toBe(404);
    recorderKey.mockReturnValueOnce(null);
    expect((await respond({ token: 't' })).status).toBe(404);
  });

  it('rejects a request without a token', async () => {
    expect((await respond({})).status).toBe(400);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('egress call key (Xyne egress fork, calls keyed by the encryption service)', () => {
  const egressCallKey = (body: Record<string, unknown> = {}) =>
    respondTo(recordingTemplateController.egressCallKey, { token: 'egress-token', keyVersion: 2, ...body });

  beforeEach(() => {
    verify.mockResolvedValue({ sub: 'EG_1', video: { room: 'room-1', recorder: true } });
    isServiceKeyed.mockReturnValue(true);
    recordingClientCallKey.mockResolvedValue('ENC:v1|tk-1|abc');
  });

  it("relays the key the encryption service encrypted to the egress's pinned recording key", async () => {
    const res = await egressCallKey();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc' });
    expect(recordingClientCallKey).toHaveBeenCalledWith(call, 2);
    expect(findByExternalId).toHaveBeenCalledWith('room-1');
  });

  it('answers not encrypted for a call keyed by the backend (or not encrypted), without asking the service', async () => {
    isServiceKeyed.mockReturnValueOnce(false);
    expect((await egressCallKey()).json).toEqual({ encrypted: false });
    findByExternalId.mockResolvedValueOnce(null);
    expect((await egressCallKey()).json).toEqual({ encrypted: false });
    expect(recordingClientCallKey).not.toHaveBeenCalled();
  });

  it('refuses a token without the recorder grant, a call not recording, and a missing key version', async () => {
    verify.mockResolvedValueOnce({ sub: 'p', video: { room: 'room-1', roomJoin: true } });
    expect((await egressCallKey()).status).toBe(403);
    findActiveByCallId.mockResolvedValueOnce(null);
    expect((await egressCallKey()).status).toBe(404);
    expect((await egressCallKey({ keyVersion: undefined })).status).toBe(400);
    expect(recordingClientCallKey).not.toHaveBeenCalled();
  });

  it('fails loudly when the service cannot re-encrypt the key', async () => {
    recordingClientCallKey.mockRejectedValueOnce(new Error('not re-encrypted'));
    expect((await egressCallKey()).status).toBe(500);
  });
});

describe('egress storage key (Xyne egress fork)', () => {
  const egress = (body: Record<string, unknown> = {}) =>
    respondTo(recordingTemplateController.egressStorageKey, {
      token: 'egress-token',
      egressId: 'EG_1',
      keyVersion: 1,
      ...body,
    });

  beforeEach(() => {
    callRecording.segmentEncryption = true;
    verify.mockResolvedValue({ sub: 'EG_1', video: { room: 'room-1', recorder: true } });
    findByEgressId.mockResolvedValue({ id: 'rec-1', callId: 'call-1' });
    findById.mockResolvedValue({ ...call, workspaceId: 'ws-1' });
    isCallEncrypted.mockReturnValue(true);
    sealRecordingStorageKey.mockResolvedValue({ wrappedKey: 'w', grant: 'g', keyVersion: 2 });
  });

  it("hands an encrypted call's egress the recording client's grant", async () => {
    const res = await egress();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ encrypt: true, recordingId: 'rec-1', grant: 'g', keyVersion: 2 });
    expect(sealRecordingStorageKey).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      recordingId: 'rec-1',
      proxyClient: { role: 'recording', version: 1 },
    });
  });

  it('says not to encrypt an unencrypted call, or when segment encryption is off', async () => {
    isCallEncrypted.mockReturnValueOnce(false);
    expect((await egress()).json).toEqual({ encrypt: false });
    callRecording.segmentEncryption = false;
    expect((await egress()).json).toEqual({ encrypt: false });
    expect(sealRecordingStorageKey).not.toHaveBeenCalled();
  });

  it('refuses a token that is not this egress, or for another room', async () => {
    verify.mockResolvedValueOnce({ sub: 'EG_other', video: { room: 'room-1', recorder: true } });
    expect((await egress()).status).toBe(403);
    verify.mockResolvedValueOnce({ sub: 'EG_1', video: { room: 'room-1' } });
    expect((await egress()).status).toBe(403);
    verify.mockResolvedValueOnce({ sub: 'EG_1', video: { room: 'room-2', recorder: true } });
    expect((await egress()).status).toBe(403);
    expect(sealRecordingStorageKey).not.toHaveBeenCalled();
  });

  it('answers 404 until the egress id is stored (egress retries), and 400 without a key version', async () => {
    findByEgressId.mockResolvedValueOnce(null);
    expect((await egress()).status).toBe(404);
    expect((await egress({ keyVersion: undefined })).status).toBe(400);
  });
});
