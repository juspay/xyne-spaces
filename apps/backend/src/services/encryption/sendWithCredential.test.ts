const config = { internal: { transitProxyEgressUrl: 'http://egress.local', transitProxyEgressKeyVersion: 2, transitProxyEgressTimeoutMs: 15000 } };
const sealEvent = jest.fn();
const register = jest.fn();
const recordApiEgress = jest.fn();

jest.mock('@/config/env', () => ({ config }));
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ sealEvent }) }));
jest.mock('@/services/encryption/outboundPendingRequests', () => ({ outboundPendingRequests: { register } }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiEgress }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

import { sendWithCredential } from './egress';

const fetchMock = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  config.internal.transitProxyEgressUrl = 'http://egress.local';
  global.fetch = fetchMock as unknown as typeof fetch;
  sealEvent.mockResolvedValue({ sealed: 'ENC:v1|tk-1|sealed' });
  register.mockResolvedValue('req-id-0123456789abcdef');
  fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ status: 201, body: { id: 'ENC:v1|tk-1|x' } }) });
});

describe('sendWithCredential', () => {
  it('registers the request, seals the credential target and delivers it through the gateway', async () => {
    const response = await sendWithCredential({
      credential: 'jira',
      purpose: 'desk.jira.sync',
      workspaceId: 'ws1',
      method: 'POST',
      path: '/rest/api/3/issue',
      headers: { Accept: 'application/json' },
      body: { summary: 'hi' },
      operation: 'jira.createIssue',
    });

    expect(register).toHaveBeenCalledWith({ credential: 'jira', purpose: 'desk.jira.sync', workspaceId: 'ws1', method: 'POST', path: '/rest/api/3/issue', body: '{"summary":"hi"}' });
    expect(sealEvent).toHaveBeenCalledWith({
      proxyClient: { role: 'egress', version: 2 },
      body: '{"summary":"hi"}',
      workspaceId: 'ws1',
      target: {
        type: 'credential',
        name: 'jira',
        purpose: 'desk.jira.sync',
        requestId: 'req-id-0123456789abcdef',
        path: '/rest/api/3/issue',
        method: 'POST',
        headers: { Accept: 'application/json' },
      },
    });
    expect(fetchMock).toHaveBeenCalledWith('http://egress.local/deliver', expect.objectContaining({ method: 'POST', body: JSON.stringify({ sealed: 'ENC:v1|tk-1|sealed' }) }));
    expect(response).toEqual({ status: 201, body: { id: 'ENC:v1|tk-1|x' }, viaGateway: true });
    expect(recordApiEgress).toHaveBeenCalledWith({ operation: 'jira.createIssue', via: 'gateway', status: 'ok' });
  });

  it('sends GET with an empty JSON body, which the hash covers', async () => {
    await sendWithCredential({ credential: 'jira', purpose: 'desk.jira.sync', workspaceId: 'ws1', path: '/rest/api/3/myself', body: { ignored: true }, operation: 'jira.me' });
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', body: '{}' }));
    expect(sealEvent).toHaveBeenCalledWith(expect.objectContaining({ body: '{}', target: expect.objectContaining({ method: 'GET' }) }));
  });

  it('never goes direct: without the gateway it throws before registering anything', async () => {
    config.internal.transitProxyEgressUrl = '';
    await expect(sendWithCredential({ credential: 'jira', purpose: 'p', workspaceId: 'ws1', path: '/x', operation: 'op' })).rejects.toThrow(/needs the egress gateway/);
    expect(register).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws when the gateway refuses the seal, and counts it as an error', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => '{"error":"Seal was already used"}' });
    await expect(sendWithCredential({ credential: 'jira', purpose: 'p', workspaceId: 'ws1', path: '/x', operation: 'op' })).rejects.toThrow(/refused op \(credential\) with status 400/);
    expect(recordApiEgress).toHaveBeenCalledWith({ operation: 'op', via: 'gateway', status: 'error' });
  });
});
