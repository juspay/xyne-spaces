/**
 * Sealed call transcripts on the backend: the transcript only ever travels as the agent's sealed
 * object, to the encryption service inside sealEvent, and the prompt carries its placeholder.
 */
const sealEvent = jest.fn();
const mockConfig = {
  env: 'development',
  llm: { callRecordingFastLitellmModel: 'fast', callRecordingThinkingLitellmModel: 'thinking' },
  internal: { transitProxyEnabled: true, transitProxyEgressUrl: 'http://egress', transitProxyEgressKeyVersion: 1 },
};

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/services/encryption', () => ({
  getEncryptionProvider: () => ({
    sealEvent,
    transformRequest: jest.fn().mockResolvedValue({ body: { content: 'ENC:v1|dek-1|reply' } }),
  }),
}));
const runLlmDirect = jest.fn();
jest.mock('@/services/callAi/directLlm', () => ({ isDirectLlmConfigured: () => true, runLlmDirect }));

import { runLlmOnGateway } from '@/services/callAi/gatewayLlm';
import { executeCallLlmWithRetry, executeStreamingLlmRequest } from '@/services/callLlmRetry';

// The agent's object as the backend relays it: an XEF1 file container, base64 (never opened here).
const SEALED = Buffer.concat([Buffer.from('XEF1'), Buffer.alloc(40, 7)]).toString('base64');
const transcript = { callId: 'room-1', sealed: SEALED };

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.internal.transitProxyEnabled = true;
  sealEvent.mockResolvedValue({ sealed: 'ENC:v1|tk-1|sealed' });
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ status: 200, body: { choices: [{ message: { content: 'ENC:v1|tk-1|cek' } }] } }),
  }) as unknown as typeof fetch;
});

describe('gateway request with a sealed transcript', () => {
  it('hands sealEvent the sealed object and the workspace; the body has only the placeholder', async () => {
    const reply = await runLlmOnGateway({
      operation: 'call_summary',
      callId: 'room-1',
      userPrompt: 'Summarise:\n{{xyne:transcript}}',
      model: 'm',
      workspaceId: 'ws-1',
      transcript,
    });
    expect(reply).toBe('ENC:v1|dek-1|reply');
    const input = sealEvent.mock.calls[0][0];
    expect(input.workspaceId).toBe('ws-1');
    expect(input.transcript).toEqual(transcript);
    expect(input.target).toEqual({ type: 'ai-call', path: '/chat/completions' });
    expect(JSON.parse(input.body).messages[0].content).toBe('Summarise:\n{{xyne:transcript}}');
    // The egress proxy gets only the sealed request, never the transcript object.
    const delivered = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(delivered).toEqual({ sealed: 'ENC:v1|tk-1|sealed' });
  });

  it('sends no transcript field without one (unchanged request)', async () => {
    await runLlmOnGateway({ operation: 'call_title', callId: 'room-1', userPrompt: 'p', model: 'm', workspaceId: 'ws-1' });
    expect(sealEvent.mock.calls[0][0]).not.toHaveProperty('transcript');
    expect(sealEvent.mock.calls[0][0]).not.toHaveProperty('workspaceId');
  });
});

describe('executeCallLlmWithRetry with a sealed transcript', () => {
  it('runs it on the gateway', async () => {
    const result = await executeCallLlmWithRetry(() => null, () => '{{xyne:transcript}}', 'call_summary', 'room-1', undefined, {
      sealed: { workspaceId: 'ws-1', transcript },
    });
    expect(result.ok).toBe(true);
    expect(sealEvent.mock.calls[0][0].transcript).toEqual(transcript);
  });

  it('never goes to LiteLLM directly: there is no plaintext to send', async () => {
    mockConfig.internal.transitProxyEnabled = false;
    const result = await executeCallLlmWithRetry(() => null, () => '{{xyne:transcript}}', 'call_summary', 'room-1', undefined, {
      sealed: { workspaceId: 'ws-1', transcript },
    });
    expect(result.ok).toBe(false);
    expect(runLlmDirect).not.toHaveBeenCalled();
    expect(sealEvent).not.toHaveBeenCalled();
  });
});

describe('executeStreamingLlmRequest with a sealed transcript (detailed summary)', () => {
  const sealedTranscript = { workspaceId: 'ws-1', transcript };

  it('runs on the gateway: the encryption service gets the object, the reply is read here', async () => {
    const decryptRequest = jest.fn().mockResolvedValue({ content: '## Summary [clf-1]' });
    const provider = jest.requireMock('@/services/encryption').getEncryptionProvider;
    jest.requireMock('@/services/encryption').getEncryptionProvider = () => ({ ...provider(), decryptRequest });
    try {
      const deltas: string[] = [];
      const result = await executeStreamingLlmRequest({
        userPrompt: 'Summarise:\n{{xyne:transcript_numbered}}',
        operation: 'detailed_summary_generation',
        callId: 'room-1',
        sealedTranscript,
        onDelta: d => {
          deltas.push(d);
        },
      });
      expect(result).toEqual({ ok: true, content: '## Summary [clf-1]' });
      expect(deltas).toEqual(['## Summary [clf-1]']);
      const input = sealEvent.mock.calls[0][0];
      expect(input.transcript).toEqual(transcript);
      expect(input.workspaceId).toBe('ws-1');
      expect(JSON.parse(input.body).messages.at(-1).content).toBe('Summarise:\n{{xyne:transcript_numbered}}');
      expect(runLlmDirect).not.toHaveBeenCalled();
    } finally {
      jest.requireMock('@/services/encryption').getEncryptionProvider = provider;
    }
  });

  it('is refused without the gateway, and for an operation whose reply is not read here', async () => {
    mockConfig.internal.transitProxyEnabled = false;
    const off = await executeStreamingLlmRequest({
      userPrompt: 'p', operation: 'detailed_summary_generation', callId: 'room-1', sealedTranscript,
    });
    expect(off.ok).toBe(false);
    mockConfig.internal.transitProxyEnabled = true;
    const other = await executeStreamingLlmRequest({
      userPrompt: 'p', operation: 'prd_generation', callId: 'room-1', sealedTranscript,
    });
    expect(other.ok).toBe(false);
    expect(runLlmDirect).not.toHaveBeenCalled();
    expect(sealEvent).not.toHaveBeenCalled();
  });
});
