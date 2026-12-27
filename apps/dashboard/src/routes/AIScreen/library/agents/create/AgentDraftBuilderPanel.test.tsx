// @vitest-environment jsdom
/** Proposals reach the form in the order they came, and Create sends what the card shows until the form has it. */
import React, { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowDefinition } from '@xyne/shared';

const m = vi.hoisted(() => ({
  open: vi.fn(),
  scope: null as null | Record<string, (...args: never[]) => unknown>,
}));
vi.mock('@/components/AIScreen/FollowUpSuggestions', () => ({ FollowUpSuggestions: () => null }));
vi.mock('@/components/icons/xyne-ai', () => ({ XyneAIStar: () => null }));
vi.mock('@/components/flowUI/FlowContext', async () => {
  const { createContext } = await import('react');
  return { FlowDraftScopeContext: createContext(null) };
});
vi.mock('@/components/Chat/XyneAISidebar/XyneAISidebar', async () => {
  const { FlowDraftScopeContext } = await import('@/components/flowUI/FlowContext');
  return {
    default: function Chat() {
      m.scope = useContext(FlowDraftScopeContext) as never;
      return null;
    },
  };
});
vi.mock('@/hooks/useClawAvailableTools', () => ({
  useClawAvailableTools: () => ({ data: undefined, isPending: false }),
}));
vi.mock('@/services/claw/agentDraftPrompt', () => ({
  AGENT_CARD_APPROVE: 'agent-draft-approve',
  AGENT_EDITS_KEY: 'agent-edits',
  agentDraftPromptQuery: vi.fn(),
  isOpenPrompt: () => false,
}));
vi.mock('@/services/claw/sealedCard', () => ({ cardOrigin: () => ({}), openCardTexts: m.open }));
vi.mock('@/services/clients/queryClient', () => ({
  queryClient: { fetchQuery: () => Promise.resolve(undefined) },
}));
vi.mock('../../../../ClawAgentsScreen/create/wizardState', () => ({
  effectiveSlug: (draft: { slug: string }) => draft.slug,
}));
vi.mock('./agentDraft', () => ({ wizardStateFromAgent: vi.fn() }));
vi.mock('./agentBuilderPrompt', () => ({ buildHiddenContext: vi.fn() }));
vi.mock('./agentDraftPatch', () => ({
  bareToolSlug: (tool: string) => tool,
  paramsToDraftPatch: ({ tools: _tools, ...patch }: Record<string, unknown>) => ({
    patch,
    problems: [],
  }),
}));
vi.mock('../detail/AgentBuilderPanel', () => ({ BUILDER_DRIVER_SLUG: 'builder' }));
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { AgentDraftBuilderPanel } from './AgentDraftBuilderPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const sealed = (n: number): string => `sealed:r_${String(n).padStart(24, '0')}`;
const card = (n: number): FlowDefinition =>
  ({
    screenId: `card-${n}`,
    components: [
      {
        type: 'agent',
        props: {
          variant: 'draft',
          agent: { name: `N${n}`, slug: `s${n}`, description: sealed(n) },
        },
      },
    ],
    data: {},
  }) as unknown as FlowDefinition;
let root: Root;
let draft: Record<string, unknown>;
let answer: Array<(opened: boolean) => void>;
const render = (): void => root.render(<Panel />);
const Panel = (): React.ReactElement => (
  <AgentDraftBuilderPanel
    draft={draft as never}
    ask={null}
    onAsk={vi.fn()}
    onApplyPatch={patch => {
      draft = { ...draft, ...patch };
      render();
    }}
  />
);
const seen = (n: number): Promise<void> =>
  act(async () => {
    m.scope!['onCardSeen']!(card(n) as never);
    await Promise.resolve();
  });
const opens = (n: number, opened = true): Promise<void> =>
  act(async () => {
    answer[n - 1]!(opened);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
const sent = (n: number): Record<string, unknown> | null => {
  const values = m.scope!['valuesForSubmit']!(card(n) as never, 'agent-draft-approve' as never);
  return values && ((values as Record<string, Record<string, unknown>>)['agent-edits'] ?? null);
};

beforeEach(() => {
  answer = [];
  m.open.mockImplementation(
    (_origin: unknown, params: Record<string, unknown>) =>
      new Promise(resolve => {
        answer.push(opened =>
          resolve(opened ? { ...params, description: `Opened ${String(params['name'])}` } : params),
        );
      }),
  );
  draft = {
    name: '',
    slug: '',
    description: 'Before',
    systemPrompt: '',
    tools: { subagents: [], direct: [], custom: [], callableAgents: [] },
  };
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  act(render);
});
afterEach(() => act(() => root.unmount()));

describe('AgentDraftBuilderPanel', () => {
  it('keeps the newest proposal, whichever opens first', async () => {
    await seen(1);
    await seen(2);
    await opens(2);
    await opens(1);
    expect(draft).toMatchObject({ name: 'N2', description: 'Opened N2' });
  });

  it('sends no edits while the card is not in the form, then the form', async () => {
    await seen(1);
    expect(sent(1)).toBeNull();
    await opens(1);
    expect(sent(1)).toMatchObject({ name: 'N1', description: 'Opened N1' });
  });

  it('leaves out a description the form could not take, unless one is typed', async () => {
    await seen(1);
    await opens(1, false);
    expect(sent(1)).toMatchObject({ name: 'N1' });
    expect(sent(1)).not.toHaveProperty('description');
    draft = { ...draft, description: 'Typed' };
    act(render);
    expect(sent(1)).toMatchObject({ description: 'Typed' });
  });
});
