import type { Request } from 'express';

// isCiphertextValue's rule (packages/shared/src/crypto/field-decrypt.ts), copied: the package
// cannot be loaded here (its root pulls in the Zero schema, ESM; its source, import.meta).
jest.mock('@xyne/shared', () => ({
  isCiphertextValue: (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    const data = /^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1];
    return data !== undefined && data.length >= 40;
  },
}));

const mockConfig = { enc: { enableDbEncryption: true, apiClientEncryptionEnabled: true } };
jest.mock('@/config/env', () => ({ config: mockConfig }));

let passthrough = false;
jest.mock('@/services/encryption/dekPassthrough', () => ({ isDekPassthrough: () => passthrough }));

// The encryption service: DEK ciphertext becomes transit ciphertext for the caller.
const transformResponse = jest.fn();
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ transformResponse }) }));

// As decryptionMiddleware: the proxy, else the session's access token.
const marked: Request[] = [];
jest.mock('@/middleware/decryptionMiddleware', () => ({
  transitCaller: (req: Request) => (req.proxyClient ? { proxyClient: req.proxyClient } : req.authToken ? { authToken: req.authToken } : {}),
  hasTransitCaller: (caller: { proxyClient?: unknown; authToken?: unknown }) => Boolean(caller.proxyClient || caller.authToken),
  markAnswerTransformed: (req: Request) => marked.push(req),
}));

import { answerForCaller, containsDekCiphertext, isDekCiphertext } from '../answerEncryption';

const base64 = 'A'.repeat(44);
const dek = `ENC:v1|dek-ws-1|${base64}`;
const transit = `ENC:v1|tk-session-1|${base64}`;
const toTransit = (value: unknown): unknown => {
  if (typeof value === 'string') return value === dek ? transit : value;
  if (Array.isArray(value)) return value.map(toTransit);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toTransit(v)]));
  return value;
};

const session = { authToken: 'token-1', user: { sid: 's-1' } } as unknown as Request;
const gateway = { proxyClient: { role: 'ingress', version: 1 }, user: { id: 'bot-1' } } as unknown as Request;
const noKey = { user: { id: 'u-1' } } as unknown as Request;

beforeEach(() => {
  passthrough = false;
  mockConfig.enc.enableDbEncryption = true;
  mockConfig.enc.apiClientEncryptionEnabled = true;
  marked.length = 0;
  transformResponse.mockReset();
  transformResponse.mockImplementation(async (body: unknown) => ({ body: toTransit(body) }));
});

describe('storage ciphertext', () => {
  it('is DEK ciphertext unless it names a transit key', () => {
    expect(isDekCiphertext(dek)).toBe(true);
    expect(isDekCiphertext(transit)).toBe(false);
    expect(isDekCiphertext('ENC: plan for Q3')).toBe(false);
    expect(containsDekCiphertext({ rows: [{ id: 1, note: dek }] })).toBe(true);
    expect(containsDekCiphertext({ rows: [{ id: 1, note: transit }] })).toBe(false);
  });
});

describe('the answer step', () => {
  it('re-encrypts DEK ciphertext at any depth for a session (CEK)', async () => {
    const body = { rows: [{ id: 1, note: dek }], total: 1 };
    await expect(answerForCaller(session, body)).resolves.toEqual({ kind: 'converted', body: { rows: [{ id: 1, note: transit }], total: 1 } });
    expect(transformResponse).toHaveBeenCalledWith(body, { authToken: 'token-1' });
    expect(marked).toEqual([session]);
  });

  it('re-encrypts it for the ingress gateway\'s key on a relayed call (GEK)', async () => {
    await expect(answerForCaller(gateway, { note: dek })).resolves.toMatchObject({ kind: 'converted' });
    expect(transformResponse).toHaveBeenCalledWith({ note: dek }, { proxyClient: { role: 'ingress', version: 1 } });
  });

  it('refuses an answer with DEK ciphertext when the request names no key, instead of sending it', async () => {
    await expect(answerForCaller(noKey, { note: dek })).resolves.toEqual({ kind: 'no-key' });
    expect(transformResponse).not.toHaveBeenCalled();
  });

  it('leaves an answer without DEK ciphertext alone off passthrough (encryptResponseBodyMiddleware handles it)', async () => {
    await expect(answerForCaller(session, { note: 'hello', other: transit })).resolves.toEqual({ kind: 'as-is', body: { note: 'hello', other: transit } });
    expect(transformResponse).not.toHaveBeenCalled();
    expect(marked).toEqual([]);
  });

  it('converts every answer under DEK passthrough, as encryptedRoute did', async () => {
    passthrough = true;
    await expect(answerForCaller(session, { note: 'plain' })).resolves.toMatchObject({ kind: 'converted' });
    expect(transformResponse).toHaveBeenCalledTimes(1);
  });

  it('sends an answer as it is under passthrough when it holds nothing stored and names no key, as before', async () => {
    passthrough = true;
    await expect(answerForCaller(noKey, { note: 'plain' })).resolves.toEqual({ kind: 'as-is', body: { note: 'plain' } });
  });

  it('never sends an answer the service left DEK ciphertext in', async () => {
    transformResponse.mockImplementation(async (body: unknown) => ({ body }));
    await expect(answerForCaller(session, { note: dek })).rejects.toThrow(/DEK/);
    expect(marked).toEqual([]);
  });

  it('does nothing with encryption off (no DEK to re-encrypt from, no client keys)', async () => {
    mockConfig.enc.apiClientEncryptionEnabled = false;
    await expect(answerForCaller(noKey, { note: dek })).resolves.toEqual({ kind: 'as-is', body: { note: dek } });
    expect(transformResponse).not.toHaveBeenCalled();
  });
});
