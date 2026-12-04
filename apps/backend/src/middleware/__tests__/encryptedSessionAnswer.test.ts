import express, { type Request } from 'express';
import request from 'supertest';
import { encryptedSessionAnswer } from '../encryptedRoute';

const mockConfig = { enc: { apiClientEncryptionEnabled: true, enableDbEncryption: true } };
let mockPassthrough = false;
const mockTransform = jest.fn<Promise<{ body: unknown }>, [unknown, unknown]>(async body => ({ body: { encrypted: body } }));
jest.mock('@/config/env', () => ({ get config() { return mockConfig; } }));
jest.mock('@xyne/shared', () => ({}));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('@/services/otel/cryptoMetrics', () => ({ getCryptoOperations: jest.fn() }));
jest.mock('@/services/encryption', () => ({
  getEncryptionProvider: () => ({ transformResponse: mockTransform }),
  isDekPassthrough: () => mockPassthrough,
  runWithDekPassthrough: (fn: () => void) => { mockPassthrough = true; fn(); },
}));
jest.mock('../decryptionMiddleware', () => ({
  transitCaller: (req: Request) => req.authToken ? { authToken: req.authToken } : {},
  hasTransitCaller: (caller: { authToken?: string }) => Boolean(caller.authToken),
  sanitizeForLog: (value: unknown) => String(value),
}));

function app(session: boolean) {
  const server = express();
  server.use((req, _res, next) => {
    req.user = { id: 'user-1', workspaceId: 'workspace-1', ...(session ? { sid: 'session-1' } : {}) } as Request['user'];
    if (session) req.authToken = 'test-session-token';
    next();
  });
  server.get('/report', ...encryptedSessionAnswer(), (_req, res) => {
    res.json({ storageCiphertext: 'opaque' });
  });
  server.use((error: { statusCode?: number; message: string }, _req: unknown, res: express.Response, _next: unknown) => {
    res.status(error.statusCode ?? 500).json({ error: error.message });
  });
  return server;
}

describe('encrypted session response boundary', () => {
  beforeEach(() => {
    mockConfig.enc.apiClientEncryptionEnabled = true;
    mockConfig.enc.enableDbEncryption = true;
    mockPassthrough = false;
    mockTransform.mockClear();
  });
  it('passes stored ciphertext through the handler and transforms the answer for the session', async () => {
    const response = await request(app(true)).get('/report');
    expect(response.status).toBe(200);
    expect(mockPassthrough).toBe(true);
    expect(mockTransform).toHaveBeenCalledWith({ storageCiphertext: 'opaque' }, { authToken: 'test-session-token' });
    expect(response.body).toEqual({ encrypted: { storageCiphertext: 'opaque' } });
  });
  it('refuses encrypted delivery without a transit session', async () => {
    expect((await request(app(false)).get('/report')).status).toBe(400);
    expect(mockPassthrough).toBe(false);
    expect(mockTransform).not.toHaveBeenCalled();
  });
  it('refuses a client-encrypted deployment without database encryption', async () => {
    mockConfig.enc.enableDbEncryption = false;
    expect((await request(app(true)).get('/report')).status).toBe(400);
    expect(mockTransform).not.toHaveBeenCalled();
  });
  it('preserves behavior with client encryption off', async () => {
    mockConfig.enc.apiClientEncryptionEnabled = false;
    const response = await request(app(true)).get('/report');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ storageCiphertext: 'opaque' });
    expect(mockTransform).not.toHaveBeenCalled();
  });
  it('fails closed if transit transformation fails', async () => {
    mockTransform.mockRejectedValueOnce(new Error('unavailable'));
    const response = await request(app(true)).get('/report');
    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: 'Failed to encrypt response body' });
  });
});
