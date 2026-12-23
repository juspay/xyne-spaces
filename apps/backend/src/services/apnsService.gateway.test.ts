/** APNs sends through the egress gateway: the request Apple gets, and what is read of its answer. */
jest.mock('@/config/env', () => {
  const { generateKeyPairSync } = require('crypto');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    mockApnsPublicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    config: {
      env: 'production',
      apns: {
        keyId: 'KEY123',
        teamId: 'TEAM456',
        bundleId: 'ai.xyne.spaces',
        p8Base64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
      },
      ssrf: { egressProxyUrl: 'http://proxy.example:3128' },
    },
  };
});
jest.mock('@/utils/logger', () => {
  const log = { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { logger: { ...log, child: () => log } };
});
const sendExternal = jest.fn();
jest.mock('@/services/encryption/egress', () => ({ isEgressGatewayOn: () => true, sendExternal: (...args: unknown[]) => sendExternal(...args) }));
const providerSend = jest.fn();
jest.mock('@parse/node-apn', () => ({
  __esModule: true,
  default: { Provider: jest.fn(() => ({ send: providerSend })), Notification: jest.fn() },
}));

import apn from '@parse/node-apn';
import jwt from 'jsonwebtoken';
import { apnsService } from './apnsService';

const { mockApnsPublicKey } = jest.requireMock('@/config/env') as { mockApnsPublicKey: string };
const payload = { type: 'INCOMING_CALL', title: 'Asha', message: 'Incoming call', notificationId: 'n-1', relatedEntityId: 'call-9' };

beforeEach(() => {
  sendExternal.mockReset();
  sendExternal.mockResolvedValue({ status: 200, body: null, viaGateway: true });
});

describe('apnsService through the egress gateway', () => {
  it('opens no connection of its own', () => {
    expect(apnsService.isSendEnabled()).toBe(true);
    expect(apn.Provider).not.toHaveBeenCalled();
  });

  it('sends a VoIP push as the request node-apn made', async () => {
    await expect(apnsService.sendVoipPush('abc123', payload)).resolves.toBe(true);

    expect(providerSend).not.toHaveBeenCalled();
    expect(sendExternal).toHaveBeenCalledTimes(1);
    const request = sendExternal.mock.calls[0][0];
    expect(request.direct.url).toBe('https://api.push.apple.com/3/device/abc123');
    expect(request.direct.method).toBe('POST');
    expect(request.body).toEqual({ ...payload, uuid: 'call-9' });
    expect(request.operation).toBe('apns-send');

    const { Authorization, ...headers } = request.direct.headers;
    expect(headers).toEqual({
      'apns-topic': 'ai.xyne.spaces.voip',
      'apns-push-type': 'voip',
      'apns-priority': '10',
      'apns-expiration': expect.stringMatching(/^\d+$/),
    });
    const [scheme, token] = Authorization.split(' ');
    expect(scheme).toBe('bearer');
    expect(jwt.verify(token, mockApnsPublicKey, { algorithms: ['ES256'] })).toMatchObject({ iss: 'TEAM456' });
    expect(jwt.decode(token, { complete: true })?.header).toMatchObject({ alg: 'ES256', kid: 'KEY123' });
  });

  it('reuses the provider token', async () => {
    await apnsService.sendVoipPush('abc123', payload);
    await apnsService.sendVoipPush('abc123', payload);
    const [first, second] = sendExternal.mock.calls.map(([request]) => request.direct.headers.Authorization);
    expect(second).toBe(first);
  });

  it('signs a new token once when Apple refuses it', async () => {
    sendExternal.mockResolvedValueOnce({ status: 403, body: null, viaGateway: true });
    await expect(apnsService.sendVoipPush('abc123', payload)).resolves.toBe(true);
    expect(sendExternal).toHaveBeenCalledTimes(2);
  });

  it('reports a push Apple refused, or the gateway did not deliver, as not sent', async () => {
    sendExternal.mockResolvedValue({ status: 410, body: null, viaGateway: true });
    await expect(apnsService.sendVoipPush('abc123', payload)).resolves.toBe(false);

    sendExternal.mockRejectedValue(new Error('Egress gateway refused apns-send'));
    await expect(apnsService.sendVoipPush('abc123', payload)).resolves.toBe(false);
  });

  it('sends a standard push with its aps', async () => {
    await expect(apnsService.sendStandardPush('abc123', payload)).resolves.toBe(true);
    const request = sendExternal.mock.calls[0][0];
    expect(request.body).toEqual({ ...payload, aps: { 'content-available': 1, alert: { title: 'Asha', body: 'Incoming call' }, sound: 'default' } });
    expect(request.direct.headers).toMatchObject({ 'apns-topic': 'ai.xyne.spaces', 'apns-push-type': 'alert', 'apns-priority': '10' });
    expect(request.direct.headers['apns-expiration']).toBeUndefined();
  });
});
