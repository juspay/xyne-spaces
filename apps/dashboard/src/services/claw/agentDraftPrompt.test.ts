import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ request: vi.fn(), seal: vi.fn() }));
vi.mock('./clawRequest', async original => ({
  ...(await original<object>()),
  clawApiRequest: m.request,
}));
vi.mock('./clawDevice', () => ({ sealedClawCreate: m.seal }));

import { trimmedIdentity } from '../../components/flowUI/nodes/agent/useDraftAgentEditor';
import {
  AGENT_CARD_APPROVE,
  AGENT_EDITS_KEY,
  agentDraftPromptQuery,
  draftPromptNote,
  isOpenPrompt,
  withSealedDraftPrompt,
} from './agentDraftPrompt';
import { ClawApiError } from './clawRequest';

beforeEach(() => vi.clearAllMocks());

describe('agentDraftPromptQuery', () => {
  it("asks for the prompt by the draft's request id", async () => {
    m.request.mockResolvedValue({ systemPrompt: 'Be brief' });
    const { queryFn } = agentDraftPromptQuery('req/1', 'pending');
    expect(await (queryFn as () => Promise<string>)()).toBe('Be brief');
    expect(m.request).toHaveBeenCalledWith('/agents/draft-requests/req%2F1/prompt', {
      texts: 'draftPrompt',
    });
  });

  it('says why there is no prompt to show', () => {
    expect(draftPromptNote('Be brief', null)).toBeNull();
    expect(draftPromptNote(undefined, null)).toContain('Loading');
    expect(draftPromptNote(undefined, new ClawApiError(404, 'x'))).toContain('Only the person');
    expect(draftPromptNote(undefined, new Error('x'))).toContain("Couldn't load");
  });

  it('tells an opened prompt from a sealed one', () => {
    expect(isOpenPrompt('Be brief')).toBe(true);
    expect(isOpenPrompt('⟦text:t_000000000000000000000001⟧')).toBe(false);
    expect(isOpenPrompt(undefined)).toBe(false);
  });
});

describe('a retyped prompt', () => {
  const identity = { name: ' Digest ', slug: 'digest', description: '' };

  it('is an edit only when it differs from the drafted one', () => {
    expect(trimmedIdentity(identity, 'Be brief')).toEqual({ ...identity, name: 'Digest' });
    expect(
      trimmedIdentity({ ...identity, systemPrompt: 'Be brief ' }, 'Be brief'),
    ).not.toHaveProperty('systemPrompt');
    expect(
      trimmedIdentity({ ...identity, systemPrompt: ' Be kind ' }, 'Be brief').systemPrompt,
    ).toBe('Be kind');
  });

  it('is sealed for a new agent row before it is sent', async () => {
    m.seal.mockResolvedValue({ name: 'Digest', systemPrompt: { box: 'b' }, id: 'c1' });
    const values = {
      agent: ['github'],
      [AGENT_EDITS_KEY]: { name: 'Digest', systemPrompt: 'Be kind' },
    };
    const sent = await withSealedDraftPrompt(AGENT_CARD_APPROVE, values);
    expect(m.seal).toHaveBeenCalledWith(values[AGENT_EDITS_KEY], {
      systemPrompt: ['agent-prompt', {}],
    });
    expect(sent).toEqual({
      agent: ['github'],
      [AGENT_EDITS_KEY]: { name: 'Digest', systemPrompt: { box: 'b' }, id: 'c1' },
    });
    expect(JSON.stringify(sent)).not.toContain('Be kind');
  });

  it('is not sealed when there is none', async () => {
    const values = { [AGENT_EDITS_KEY]: { name: 'Digest' } };
    expect(await withSealedDraftPrompt(AGENT_CARD_APPROVE, values)).toBe(values);
    expect(m.seal).not.toHaveBeenCalled();
  });

  it('is not sent when the draft is declined', async () => {
    const values = { agent: [], [AGENT_EDITS_KEY]: { systemPrompt: 'Be kind' } };
    expect(await withSealedDraftPrompt('agent-draft-decline', values)).toEqual({ agent: [] });
    expect(m.seal).not.toHaveBeenCalled();
  });
});
