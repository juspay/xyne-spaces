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
// Both pull in @xyne/shared's ESM build, which jest does not parse. These prompts are plain text
// (no sealed parts) and the facts path is not exercised here.
jest.mock('@/services/encryption/facts', () => ({ deriveFactsFromPlaintext: jest.fn() }));
jest.mock('@/services/llm/sealedPrompt', () => ({ holdsSealed: () => false }));
jest.mock('@xyne/shared/crypto/canvasBlob', () => ({
  isEncryptedBlob: (v: unknown) => typeof v === 'object' && v !== null && (v as { _enc?: unknown })._enc === 'v1',
}));
const runLlmDirect = jest.fn();
jest.mock('@/services/callAi/directLlm', () => ({ isDirectLlmConfigured: () => true, runLlmDirect }));

import { runLlmOnGateway, runLlmOnGatewayForAgent } from '@/services/callAi/gatewayLlm';
import {
  executeCallLlmWithRetry,
  executeStreamingLlmRequest,
  newSealedTranscriptNonce,
  sealedTranscriptNumberedPlaceholder,
  sealedTranscriptPlaceholder,
} from '@/services/callLlmRetry';

// The agent's object as the backend relays it: an XEF1 file container, base64 (never opened here).
const SEALED = Buffer.concat([Buffer.from('XEF1'), Buffer.alloc(40, 7)]).toString('base64');
const transcript = { callId: 'room-1', sealed: SEALED, nonce: 'n0nce-n0nce-n0nce' };
const TOKEN = '{{xyne:transcript:n0nce-n0nce-n0nce}}';
const NUMBERED_TOKEN = '{{xyne:transcript_numbered:n0nce-n0nce-n0nce}}';

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.internal.transitProxyEnabled = true;
  sealEvent.mockResolvedValue({ sealed: 'ENC:v1|tk-1|sealed' });
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ status: 200, body: { choices: [{ message: { content: 'ENC:v1|tk-1|cek' } }] } }),
  }) as unknown as typeof fetch;
});

describe('an answer sealed for the transcription agent', () => {
  const task = {
    operation: 'meet_chat_answer',
    callId: 'room-1',
    userPrompt: TOKEN,
    model: 'm',
    workspaceId: 'ws-1',
    transcript,
    replyValue: { purpose: 'meet-chat-answer' as const },
  };
  const delivering = (body: unknown) =>
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ status: 200, body }) });

  it('asks the seal for replyValue and relays the sealed answer unopened', async () => {
    delivering({ answer: 'XT1.AAAABBBBccccDDDD' });
    expect(await runLlmOnGatewayForAgent(task)).toBe('XT1.AAAABBBBccccDDDD');
    const input = sealEvent.mock.calls[0][0];
    expect(input.replyValue).toEqual({ purpose: 'meet-chat-answer' });
    expect(input.transcript).toEqual(transcript);
  });

  it('refuses anything that is not an agent-sealed value', async () => {
    delivering({ choices: [{ message: { content: 'ENC:v1|tk-1|cek' } }] });
    await expect(runLlmOnGatewayForAgent(task)).rejects.toThrow('not an answer sealed for the agent');
    delivering({ answer: 'plain text answer' });
    await expect(runLlmOnGatewayForAgent(task)).rejects.toThrow('not an answer sealed for the agent');
  });
});

describe('gateway request with a sealed transcript', () => {
  it('hands sealEvent the sealed object and the workspace; the body has only the placeholder', async () => {
    const reply = await runLlmOnGateway({
      operation: 'call_summary',
      callId: 'room-1',
      userPrompt: `Summarise:\n${TOKEN}`,
      model: 'm',
      workspaceId: 'ws-1',
      transcript,
    });
    expect(reply).toBe('ENC:v1|dek-1|reply');
    const input = sealEvent.mock.calls[0][0];
    expect(input.workspaceId).toBe('ws-1');
    expect(input.transcript).toEqual(transcript);
    expect(input.target).toEqual({ type: 'ai-call', path: '/chat/completions' });
    expect(JSON.parse(input.body).messages[0].content).toBe(`Summarise:\n${TOKEN}`);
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
    const result = await executeCallLlmWithRetry(() => null, () => TOKEN, 'call_summary', 'room-1', undefined, {
      sealed: { workspaceId: 'ws-1', transcript },
    });
    expect(result.ok).toBe(true);
    expect(sealEvent.mock.calls[0][0].transcript).toEqual(transcript);
  });

  it('never goes to LiteLLM directly: there is no plaintext to send', async () => {
    mockConfig.internal.transitProxyEnabled = false;
    const result = await executeCallLlmWithRetry(() => null, () => TOKEN, 'call_summary', 'room-1', undefined, {
      sealed: { workspaceId: 'ws-1', transcript },
    });
    expect(result.ok).toBe(false);
    expect(runLlmDirect).not.toHaveBeenCalled();
    expect(sealEvent).not.toHaveBeenCalled();
  });
});

describe('executeStreamingLlmRequest with a sealed transcript (detailed summary)', () => {
  const sealedTranscript = { workspaceId: 'ws-1', transcript };

  it('never decrypts a reply here: without replyCanvas it is refused', async () => {
    const decryptRequest = jest.fn();
    const provider = jest.requireMock('@/services/encryption').getEncryptionProvider;
    jest.requireMock('@/services/encryption').getEncryptionProvider = () => ({ ...provider(), decryptRequest });
    try {
      const result = await executeStreamingLlmRequest({
        userPrompt: `Summarise:\n${NUMBERED_TOKEN}`,
        operation: 'detailed_summary_generation',
        callId: 'room-1',
        sealedTranscript,
      });
      expect(result.ok).toBe(false);
      expect(sealEvent).not.toHaveBeenCalled();
      expect(decryptRequest).not.toHaveBeenCalled();
      expect(runLlmDirect).not.toHaveBeenCalled();
    } finally {
      jest.requireMock('@/services/encryption').getEncryptionProvider = provider;
    }
  });

  it('goes through the sealed summary canvas: Enc gets the object, the backend only the sealed canvas', async () => {
    const composeCanvas = jest.fn().mockResolvedValue({
      content: { _enc: 'v1', keyVersion: 1, data: 'c' },
      facts: { mentions: [] },
      markedItems: [],
    });
    const provider = jest.requireMock('@/services/encryption').getEncryptionProvider;
    jest.requireMock('@/services/encryption').getEncryptionProvider = () => ({ ...provider(), composeCanvas });
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ status: 200, body: { rawSummary: { _enc: 'v1', keyVersion: 1, data: 'r' } } }),
    });
    try {
      const replyCanvas = { canvasId: 'cnv-1', workspaceId: 'ws-1', compose: { template: 'canvasSealedCallSummary' as const, inputs: {} } };
      const result = await executeStreamingLlmRequest({
        userPrompt: `Summarise:\n${NUMBERED_TOKEN}`,
        operation: 'detailed_summary_generation',
        callId: 'room-1',
        sealedTranscript,
        replyCanvas,
      });
      expect(result).toEqual({ ok: true, content: '' });
      const input = sealEvent.mock.calls[0][0];
      expect(input.transcript).toEqual(transcript);
      expect(input.replyCanvas).toBeDefined();
      expect(JSON.parse(input.body).messages.at(-1).content).toBe(`Summarise:\n${NUMBERED_TOKEN}`);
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

describe('placeholders', () => {
  it('carry the run nonce, so text a user typed is never taken for one', () => {
    const nonce = newSealedTranscriptNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newSealedTranscriptNonce()).not.toBe(nonce);
    expect(sealedTranscriptPlaceholder({ nonce })).toBe(`{{xyne:transcript:${nonce}}}`);
    expect(sealedTranscriptNumberedPlaceholder({ nonce })).toBe(`{{xyne:transcript_numbered:${nonce}}}`);
  });
});
