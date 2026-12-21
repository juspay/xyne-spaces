const mockFlags: Record<string, boolean> = {};
const mockUrl = { value: '' };
jest.mock('@/services/superpositionClient', () => ({
  superpositionClient: {
    getBooleanValue: jest.fn(async (key: string) => mockFlags[key] ?? false),
    getStringValue: jest.fn(async () => mockUrl.value),
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));

import { resolveCallSttRouting } from './callSttRouting';

describe('resolveCallSttRouting', () => {
  beforeEach(() => {
    Object.keys(mockFlags).forEach(key => delete mockFlags[key]);
    mockUrl.value = '';
  });

  it("names no provider by default, so the agent's STT_MODEL runs", async () => {
    expect(await resolveCallSttRouting({ workspaceId: 'w' })).toEqual({});
  });

  it("NeuroLink takes over when its flag is on, evaluated against the agent's own STT", async () => {
    mockFlags.call_stt_neurolink_enabled = true;
    mockFlags.call_stt_eval_enabled = true;
    mockUrl.value = 'https://nl.example.com/';
    expect(await resolveCallSttRouting({ workspaceId: 'w' })).toEqual({
      sttModel: 'neurolink',
      sttShadowModel: 'env',
      neurolinkUrl: 'https://nl.example.com',
    });
  });

  it("evaluates NeuroLink beside the agent's STT without replacing it", async () => {
    mockFlags.call_stt_eval_enabled = true;
    expect(await resolveCallSttRouting({ workspaceId: 'w' })).toEqual({ sttShadowModel: 'neurolink' });
  });
});
