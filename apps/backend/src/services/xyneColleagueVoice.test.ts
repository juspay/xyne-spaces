const getXyneColleagueVoicePrompt = jest.fn();
const mockConfig = { xyneClaw: { enabled: true } };

jest.mock('@/automations/services/claw-client', () => ({ clawClient: { getXyneColleagueVoicePrompt } }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));

import { colleagueVoicePrompt, DEFAULT_COLLEAGUE_VOICE_PROMPT, MAX_COLLEAGUE_VOICE_PROMPT_CHARS } from './xyneColleagueVoice';

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.xyneClaw.enabled = true;
});

describe('colleagueVoicePrompt', () => {
  it("is the one a claw admin set", async () => {
    getXyneColleagueVoicePrompt.mockResolvedValue(' Be brief. ');
    expect(await colleagueVoicePrompt()).toBe('Be brief.');
  });

  it('is the built-in one when none is set, claw-auth fails, or there is no Claw', async () => {
    getXyneColleagueVoicePrompt.mockResolvedValue(null);
    expect(await colleagueVoicePrompt()).toBe(DEFAULT_COLLEAGUE_VOICE_PROMPT);
    getXyneColleagueVoicePrompt.mockRejectedValue(new Error('down'));
    expect(await colleagueVoicePrompt()).toBe(DEFAULT_COLLEAGUE_VOICE_PROMPT);
    mockConfig.xyneClaw.enabled = false;
    getXyneColleagueVoicePrompt.mockClear();
    expect(await colleagueVoicePrompt()).toBe(DEFAULT_COLLEAGUE_VOICE_PROMPT);
    expect(getXyneColleagueVoicePrompt).not.toHaveBeenCalled();
  });

  it('is the built-in one when the saved one is longer than the encryption service seals', async () => {
    getXyneColleagueVoicePrompt.mockResolvedValue('a'.repeat(MAX_COLLEAGUE_VOICE_PROMPT_CHARS));
    expect(await colleagueVoicePrompt()).toHaveLength(MAX_COLLEAGUE_VOICE_PROMPT_CHARS);
    getXyneColleagueVoicePrompt.mockResolvedValue('a'.repeat(MAX_COLLEAGUE_VOICE_PROMPT_CHARS + 1));
    expect(await colleagueVoicePrompt()).toBe(DEFAULT_COLLEAGUE_VOICE_PROMPT);
  });
});
