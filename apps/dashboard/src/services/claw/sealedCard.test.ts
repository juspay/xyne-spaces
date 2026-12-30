import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowDefinition } from '@xyne/shared';

const id = (n: number): string => `r_${String(n).padStart(24, '0')}`;
const openClawRunText = vi.hoisted(() => vi.fn());
vi.mock('./clawRequest', () => ({ openClawRunText, clawApiRequest: vi.fn(), ClawApiError: Error }));
vi.mock('./clawDevice', () => ({ sealedClawCreate: vi.fn() }));

import { AGENT_CARD_APPROVE, AGENT_EDITS_KEY } from './agentDraftPrompt';
import { cardOrigin, openCardTexts, withOpenedDescription } from './sealedCard';

const flow = {
  screenId: 's1',
  components: [
    { id: 'agent', type: 'agent', props: { agent: { description: `sealed:${id(1)}` } } },
  ],
  data: { agentSlug: 'helper', conversationId: 'conv-1' },
} as unknown as FlowDefinition;

beforeEach(() => {
  openClawRunText.mockReset();
  openClawRunText.mockImplementation((_slug: string, _conv: string, markers: string[]) =>
    Promise.resolve(
      markers.map(marker => (marker === `⟦ref:${id(1)}⟧` ? 'Sorts tickets' : marker)),
    ),
  );
});

describe('openCardTexts', () => {
  it('opens a card from the agent and chat it was made in, and leaves what stays shut', async () => {
    const opened = await openCardTexts(cardOrigin(flow), [`sealed:${id(1)}`, `sealed:${id(2)}`]);
    expect(opened).toEqual(['Sorts tickets', `sealed:${id(2)}`]);
    expect(openClawRunText.mock.calls[0]?.slice(0, 2)).toEqual(['helper', 'conv-1']);
  });

  it('opens one posted elsewhere from the chat its run was in', async () => {
    const elsewhere = { ...flow, data: { ...flow.data, runConversationId: 'run-conv' } };
    expect(await openCardTexts(cardOrigin(elsewhere), `sealed:${id(1)}`)).toBe('Sorts tickets');
    expect(openClawRunText.mock.calls[0]).toEqual(['helper', 'run-conv', [`⟦ref:${id(1)}⟧`], true]);
  });

  it('asks for nothing without a chat', async () => {
    expect(await openCardTexts({}, `sealed:${id(1)}`)).toBe(`sealed:${id(1)}`);
    expect(openClawRunText).not.toHaveBeenCalled();
  });
});

describe('withOpenedDescription', () => {
  it('sends the drafted description opened, beside the other edits', async () => {
    const values = { [AGENT_EDITS_KEY]: { name: 'Two' } };
    expect(await withOpenedDescription(flow, AGENT_CARD_APPROVE, values)).toEqual({
      [AGENT_EDITS_KEY]: { name: 'Two', description: 'Sorts tickets' },
    });
  });

  it('keeps a retyped description', async () => {
    const values = { [AGENT_EDITS_KEY]: { description: 'Mine' } };
    expect(await withOpenedDescription(flow, AGENT_CARD_APPROVE, values)).toEqual(values);
  });

  it('sends none it could not open, never the note that stood there', async () => {
    openClawRunText.mockImplementation((_s: string, _c: string, markers: string[]) =>
      Promise.resolve(markers),
    );
    for (const description of [undefined, 'Loading…', '(open Claw on the web to read this)']) {
      const values = { [AGENT_EDITS_KEY]: { name: 'Two', description } };
      expect(await withOpenedDescription(flow, AGENT_CARD_APPROVE, values)).toEqual({
        [AGENT_EDITS_KEY]: { name: 'Two' },
      });
    }
  });

  it('leaves a decline alone', async () => {
    expect(await withOpenedDescription(flow, 'agent-draft-reject', {})).toEqual({});
  });
});
