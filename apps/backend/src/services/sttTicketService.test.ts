const mockIssue = jest.fn();
const mockInternal = { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 1 };
jest.mock('@/config/env', () => ({ config: { internal: mockInternal } }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ issueSttTickets: mockIssue }) }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));

import { RECORDING_PROVIDERS, STT_TICKETS_HEADER, issueCallSttTickets, restSttTicketsHeader } from './sttTicketService';
import { logger } from '@/utils/logger';

type Input = { providers: string[]; scope: { type: string; id: string }; ttlSecs: number; hosts?: Record<string, string> };
const inputs = (): Input[] => mockIssue.mock.calls.map(([input]) => input as Input);
const decode = (headers: Record<string, string>): unknown =>
  JSON.parse(Buffer.from(headers[STT_TICKETS_HEADER] as string, 'base64').toString('utf8'));

describe('sttTicketService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInternal.transitProxyEgressUrl = 'http://egress:3021';
    mockIssue.mockImplementation(async ({ providers }: Input) => ({
      tickets: Object.fromEntries(providers.map(p => [p, `ENC:v1|tk-1|${p}`])),
      expiresAt: 1,
    }));
  });

  it('gives a call its STT, eval STT and the agent fallbacks, once each, for 4 hours', async () => {
    const tickets = await issueCallSttTickets('call-1', { sttModel: 'Deepgram', sttShadowModel: 'azure' });
    expect(Object.keys(tickets ?? {}).sort()).toEqual(['azure', 'chutes', 'deepgram']);
    expect(inputs()).toHaveLength(1);
    expect(inputs()[0]).toMatchObject({ ttlSecs: 4 * 60 * 60, scope: { type: 'call', id: 'call-1' } });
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
    expect(inputs()[0]?.hosts).toEqual({ neurolink: 'nl.example.com' });
  });

  it('gives a recording job google only, a voice clip every provider the agent may pick', async () => {
    expect(decode(await restSttTicketsHeader({ type: 'job', id: 'j1' }, 3600, RECORDING_PROVIDERS))).toEqual({ google: 'ENC:v1|tk-1|google' });
    expect(Object.keys(decode(await restSttTicketsHeader({ type: 'user', id: 'u1' })) as object).sort()).toEqual(['azure', 'deepgram', 'google']);
  });

  it('makes any scope id safe', async () => {
    await restSttTicketsHeader({ type: 'job', id: `a/b c${'x'.repeat(200)}` });
    expect(inputs()[0]?.scope.id).toMatch(/^a_b_cx{123}$/);
  });

  it('passes on only the configured providers, quietly', async () => {
    mockIssue.mockResolvedValue({ tickets: { google: 'ENC:v1|tk-1|g' }, expiresAt: 1 });
    expect(await issueCallSttTickets('call-1', {}, 'google')).toEqual({ google: 'ENC:v1|tk-1|g' });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a failure and goes on without tickets', async () => {
    mockIssue.mockRejectedValue(new Error('boom'));
    expect(await issueCallSttTickets('call-1', {}, 'google')).toEqual({});
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('issues nothing without the egress proxy', async () => {
    mockInternal.transitProxyEgressUrl = '';
    expect(await issueCallSttTickets('call-1', {})).toBeNull();
    expect(await restSttTicketsHeader({ type: 'job', id: 'j1' })).toEqual({});
    expect(mockIssue).not.toHaveBeenCalled();
  });
});
