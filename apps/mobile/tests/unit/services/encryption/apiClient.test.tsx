/**
 * apiRequest with transit encryption: responses are decrypted only with a keyring, request
 * bodies are encrypted by the route's manifest rule, and a stale manifest is retried once. A body
 * that may need encrypting is never sent in plaintext: it waits for the keyring or fails, and
 * without the app's setup it is encrypted from the workspace's saved setup or not sent.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

class MockMtlsRequestError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public responseBody: string,
  ) {
    super(message);
  }
}

const mockRequestJson = jest.fn<(path: string, options?: unknown) => Promise<unknown>>();
const mockRefetchManifest = jest.fn<(version?: number) => Promise<boolean>>();
const mockRefreshManifest = jest.fn<() => Promise<object | null>>();
let mockKeyring: object | null = null;
let mockManifest: object | null = null;
let mockState: 'unset' | 'off' | 'pending' | 'on' = 'unset';
const mockWait = jest.fn<(timeoutMs: number) => Promise<object | null | 'timeout'>>();
const mockSaved = jest.fn<(workspaceId: string) => Promise<object | 'off' | null>>();

const RULE = { type: 'REQUEST', value: 'POST /notes', fields: { text: { client: true } } };

jest.mock('@/src/services/MtlsApiService', () => ({
  MtlsRequestError: MockMtlsRequestError,
  isMtlsRequestError: (error: unknown) => error instanceof MockMtlsRequestError,
  mtlsRequestJson: (path: string, options?: unknown) => mockRequestJson(path, options),
  mtlsRequestText: jest.fn(),
}));

jest.mock('@/src/services/encryption/activeKeyring', () => ({
  getActiveKeyring: () => mockKeyring,
  getApiEncryptionState: () => mockState,
  waitForApiEncryption: (timeoutMs: number) => mockWait(timeoutMs),
}));

jest.mock('@/src/services/encryption/savedKeyring', () => ({
  savedApiEncryption: (workspaceId: string) => mockSaved(workspaceId),
}));

jest.mock('@xyne/shared', () => ({
  CLIENT_MANIFEST_STALE_CODE: 'ENC_MANIFEST_STALE',
  decryptTransitFields: async (data: Record<string, unknown>) => ({ ...data, decrypted: true }),
  encryptField: async (value: string) => `ENC(${value})`,
  getClientManifest: () => mockManifest,
  refetchClientManifest: (version?: number) => mockRefetchManifest(version),
  refreshClientManifest: () => mockRefreshManifest(),
  findRequestRule: (_manifest: unknown, method: string, path: string) =>
    method === 'POST' && path === '/notes' ? RULE : undefined,
  encryptBodyWithRule: async (
    body: Record<string, unknown>,
    rule: typeof RULE,
    encrypt: (value: string, field: string) => Promise<string>,
  ) => {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      const fieldRule = rule.fields[key as keyof typeof rule.fields];
      result[key] =
        fieldRule?.client && typeof value === 'string' ? await encrypt(value, key) : value;
    }
    return { body: result, unknownKeys: [] };
  },
}));

const { apiGet, apiPost, EncryptionNotReadyError } =
  require('@/src/services/apiClient') as typeof import('@/src/services/apiClient');

const sentBody = (call: number): unknown =>
  (mockRequestJson.mock.calls[call]?.[1] as { body?: unknown }).body;

beforeEach(() => {
  mockRequestJson.mockReset();
  mockRefetchManifest.mockReset();
  mockRefreshManifest.mockReset();
  mockRefreshManifest.mockResolvedValue(null);
  mockKeyring = null;
  mockManifest = null;
  mockState = 'unset';
  mockWait.mockReset();
  mockSaved.mockReset();
});

describe('apiRequest response decryption', () => {
  it('decrypts transit fields when there is a keyring', async () => {
    mockKeyring = {};
    mockRequestJson.mockResolvedValue({ title: 'x' });

    await expect(apiGet('/notes')).resolves.toEqual({ title: 'x', decrypted: true });
  });

  it('returns the response as is without a keyring', async () => {
    mockRequestJson.mockResolvedValue({ title: 'x' });

    await expect(apiGet('/notes')).resolves.toEqual({ title: 'x' });
  });
});

describe('apiRequest body encryption', () => {
  it('encrypts only the fields the manifest rule marks client: true', async () => {
    mockKeyring = {};
    mockManifest = {};
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'secret', tag: 'plain' });

    expect(sentBody(0)).toEqual({ text: 'ENC(secret)', tag: 'plain' });
  });

  it('sends the body unchanged when the route has no rule', async () => {
    mockKeyring = {};
    mockManifest = {};
    mockRequestJson.mockResolvedValue({});

    await apiPost('/other', { text: 'secret' });

    expect(sentBody(0)).toEqual({ text: 'secret' });
  });

  it('fetches the rules once more when encryption is on and it has none, and encrypts by them', async () => {
    mockKeyring = {};
    mockRefreshManifest.mockImplementation(async () => {
      mockManifest = {};
      return mockManifest;
    });
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'secret' });

    expect(mockRefreshManifest).toHaveBeenCalledTimes(1);
    expect(sentBody(0)).toEqual({ text: 'ENC(secret)' });
  });

  it('sends nothing when encryption is on and the server gives no rules', async () => {
    mockKeyring = {};
    mockRefreshManifest.mockResolvedValue(null);

    await expect(apiPost('/notes', { text: 'secret' })).rejects.toBeInstanceOf(
      EncryptionNotReadyError,
    );
    mockRefreshManifest.mockRejectedValue(new Error('offline'));
    await expect(apiPost('/other', { text: 'secret' })).rejects.toBeInstanceOf(
      EncryptionNotReadyError,
    );

    expect(mockRequestJson).not.toHaveBeenCalled();
  });

  it('refreshes a stale manifest and re-sends once, encrypted from the original body', async () => {
    mockKeyring = {};
    mockManifest = {};
    const stale = JSON.stringify({ code: 'ENC_MANIFEST_STALE', latestVersion: 3 });
    mockRequestJson
      .mockRejectedValueOnce(new MockMtlsRequestError('Conflict', 409, stale))
      .mockResolvedValueOnce({ ok: true });
    mockRefetchManifest.mockResolvedValue(true);

    await expect(apiPost('/notes', { text: 'secret' })).resolves.toEqual({
      ok: true,
      decrypted: true,
    });

    expect(mockRefetchManifest).toHaveBeenCalledWith(3);
    expect(mockRequestJson).toHaveBeenCalledTimes(2);
    expect(sentBody(1)).toEqual({ text: 'ENC(secret)' });
  });

  it('does not retry other errors', async () => {
    mockRequestJson.mockRejectedValue(
      new MockMtlsRequestError('Conflict', 409, '{"code":"OTHER"}'),
    );

    await expect(apiPost('/notes', { text: 'secret' })).rejects.toThrow('Conflict');

    expect(mockRefetchManifest).not.toHaveBeenCalled();
    expect(mockRequestJson).toHaveBeenCalledTimes(1);
  });
});

describe('a body that may need encrypting, before the keyring is set', () => {
  it('waits for the keyring and sends the body encrypted', async () => {
    mockState = 'pending';
    mockWait.mockImplementation(async () => {
      mockManifest = {};
      return {};
    });
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'secret' });

    expect(mockWait).toHaveBeenCalledWith(10_000);
    expect(sentBody(0)).toEqual({ text: 'ENC(secret)' });
  });

  it('fails without sending when the keyring does not come in time', async () => {
    mockState = 'pending';
    mockWait.mockResolvedValue('timeout');

    await expect(apiPost('/notes', { text: 'secret' })).rejects.toBeInstanceOf(
      EncryptionNotReadyError,
    );

    expect(mockRequestJson).not.toHaveBeenCalled();
  });

  it('sends at once, as written, a route the last manifest has no rule for', async () => {
    mockState = 'pending';
    mockManifest = {};
    mockRequestJson.mockResolvedValue({});

    await apiPost('/other', { text: 'plain' });

    expect(mockWait).not.toHaveBeenCalled();
    expect(sentBody(0)).toEqual({ text: 'plain' });
  });

  it('sends as written when the server said encryption is off', async () => {
    mockState = 'off';
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'plain' });

    expect(mockWait).not.toHaveBeenCalled();
    expect(sentBody(0)).toEqual({ text: 'plain' });
  });

  it('does not wait for a request without a body to encrypt', async () => {
    mockState = 'pending';
    mockRequestJson.mockResolvedValue({});

    await apiGet('/notes');

    expect(mockWait).not.toHaveBeenCalled();
  });
});

describe("a body sent without the app's setup (a reply from a closed app)", () => {
  it("is encrypted from the workspace's saved setup", async () => {
    mockSaved.mockImplementation(async () => {
      mockManifest = {};
      return {};
    });
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'secret' }, { workspaceId: 'ws-1' });

    expect(mockSaved).toHaveBeenCalledWith('ws-1');
    expect(sentBody(0)).toEqual({ text: 'ENC(secret)' });
  });

  it('goes as written when the saved setup says encryption is off', async () => {
    mockSaved.mockResolvedValue('off');
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'plain' }, { workspaceId: 'ws-1' });

    expect(sentBody(0)).toEqual({ text: 'plain' });
  });

  it('is not sent when no saved setup can serve it', async () => {
    mockSaved.mockResolvedValue(null);

    await expect(
      apiPost('/notes', { text: 'secret' }, { workspaceId: 'ws-1' }),
    ).rejects.toBeInstanceOf(EncryptionNotReadyError);

    expect(mockRequestJson).not.toHaveBeenCalled();
  });

  it('goes as written when it names no workspace (signed out)', async () => {
    mockRequestJson.mockResolvedValue({});

    await apiPost('/notes', { text: 'plain' });

    expect(mockSaved).not.toHaveBeenCalled();
    expect(sentBody(0)).toEqual({ text: 'plain' });
  });

  it('ends a session without waiting for a setup that may never finish', async () => {
    mockState = 'pending';
    await apiPost('/v2/auth/logout', { userId: 'u1' });
    expect(mockWait).not.toHaveBeenCalled();
    expect(sentBody(0)).toEqual({ userId: 'u1' });
  });
});
