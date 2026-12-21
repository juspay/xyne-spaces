const mockIssue = jest.fn();
const mockInternal = { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 1 };
jest.mock('@/config/env', () => ({ config: { internal: mockInternal } }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ issueSttTicket: mockIssue }) }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));

import { RECORDING_PROVIDERS, STT_TICKETS_HEADER, issueCallSttTickets, restSttTicketsHeader } from './sttTicketService';
import { logger } from '@/utils/logger';

type Input = { provider: string; scope: { type: string; id: string }; ttlSecs: number; host?: string };
const inputs = (): Input[] => mockIssue.mock.calls.map(([input]) => input as Input);
const decode = (headers: Record<string, string>): unknown =>
  JSON.parse(Buffer.from(headers[STT_TICKETS_HEADER] as string, 'base64').toString('utf8'));

describe('sttTicketService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInternal.transitProxyEgressUrl = 'http://egress:3021';
    mockIssue.mockImplementation(async ({ provider }: Input) => ({ ticket: `ENC:v1|tk-1|${provider}`, expiresAt: 1 }));
  });

  it('gives a call its STT, eval STT and the agent fallbacks, once each, for 4 hours', async () => {
    const tickets = await issueCallSttTickets('call-1', { sttModel: 'Deepgram', sttShadowModel: 'azure' });
    expect(Object.keys(tickets ?? {}).sort()).toEqual(['azure', 'chutes', 'deepgram']);
    expect(inputs().every(i => i.ttlSecs === 4 * 60 * 60 && i.scope.type === 'call')).toBe(true);
  });

  it("follows the agent's STT_MODEL when the call names none, with no provider hardcoded", async () => {
    expect(Object.keys((await issueCallSttTickets('call-1', {}, 'deepgram')) ?? {}).sort()).toEqual(['azure', 'chutes', 'deepgram']);
    expect(Object.keys((await issueCallSttTickets('call-1', {})) ?? {}).sort()).toEqual(['azure', 'chutes']);
  });

  it("covers both STTs of an evaluated NeuroLink call ('env' is the agent's own)", async () => {
    const tickets = await issueCallSttTickets('call-1', { sttModel: 'neurolink', sttShadowModel: 'env' }, 'google');
    expect(Object.keys(tickets ?? {}).sort()).toEqual(['azure', 'chutes', 'google', 'neurolink']);
  });

  it('binds only the NeuroLink ticket to the workspace host', async () => {
    await issueCallSttTickets('call-1', { sttModel: 'neurolink', neurolinkUrl: 'wss://NL.example.com/x' });
    expect(inputs().map(i => [i.provider, i.host])).toEqual([['neurolink', 'nl.example.com'], ['azure', undefined], ['chutes', undefined]]);
  });

  it('gives a recording job google only, a voice clip every provider the agent may pick', async () => {
    expect(decode(await restSttTicketsHeader({ type: 'job', id: 'j1' }, 3600, RECORDING_PROVIDERS))).toEqual({ google: 'ENC:v1|tk-1|google' });
    expect(Object.keys(decode(await restSttTicketsHeader({ type: 'user', id: 'u1' })) as object).sort()).toEqual(['azure', 'deepgram', 'google']);
  });

  it('makes any scope id safe', async () => {
    await restSttTicketsHeader({ type: 'job', id: `a/b c${'x'.repeat(200)}` });
    expect(inputs()[0]?.scope.id).toMatch(/^a_b_cx{123}$/);
  });

  it('skips a provider that is not configured quietly, and logs any other failure', async () => {
    mockIssue.mockImplementation(async ({ provider }: Input) => {
      if (provider === 'azure') throw Object.assign(new Error('400'), { body: { code: 'ENC_STT_PROVIDER_UNKNOWN' } });
      if (provider === 'chutes') throw new Error('boom');
      return { ticket: 'ENC:v1|tk-1|g', expiresAt: 1 };
    });
    expect(await issueCallSttTickets('call-1', {}, 'google')).toEqual({ google: 'ENC:v1|tk-1|g' });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('issues nothing without the egress proxy', async () => {
    mockInternal.transitProxyEgressUrl = '';
    expect(await issueCallSttTickets('call-1', {})).toBeNull();
    expect(await restSttTicketsHeader({ type: 'job', id: 'j1' })).toEqual({});
    expect(mockIssue).not.toHaveBeenCalled();
  });
});
