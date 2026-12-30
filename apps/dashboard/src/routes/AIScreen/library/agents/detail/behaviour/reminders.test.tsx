// @vitest-environment jsdom
/** The reminder boxes of the Behaviour tab: what others saved shows, and is never saved over. */
import React, { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn(), none: () => null }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: (): Promise<void> => Promise.resolve() }),
}));
vi.mock('sonner', () => ({ toast: { error: m.error, success: vi.fn() } }));
vi.mock('@/components/ui/Button/index', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button onClick={onClick} data-track-category='test' data-track-name='test'>
      {children}
    </button>
  ),
}));
vi.mock('@/components/ui/MultiSelect', () => ({ MultiSelect: m.none }));
vi.mock('@/components/ClawDeviceApproval/ClawDeviceApproval', () => ({ ClawSealedText: m.none }));
vi.mock('@/hooks/useClawResearchAgentOptions', () => ({
  useClawResearchAgentOptions: () => ({ products: [], repositories: [] }),
}));
vi.mock('@/services/claw/clawRequest', () => ({ clawErrorText: String }));
vi.mock(
  '@/services/claw/behaviourConfig',
  async () => await import('../../../../../../services/claw/behaviourConfig'),
);
vi.mock(
  '@/services/claw/delegationBudget',
  async () => await import('../../../../../../services/claw/delegationBudget'),
);
vi.mock('../../../shared/primitives/DetailPrimitives', () => {
  const Part = ({ children }: { children?: ReactNode }): ReactElement => <>{children}</>;
  return {
    DetailCard: Part,
    DetailLockedNote: Part,
    DetailSection: Part,
    DetailValue: Part,
    ReadOnlyBadge: m.none,
  };
});
vi.mock('./BehaviourRows', () => ({
  BehaviourEditButton: m.none,
  BehaviourRow: m.none,
  BehaviourSelect: m.none,
  BehaviourToggle: m.none,
}));
vi.mock('./agentBuildingConfig', () => ({
  applyAgentBuildingTool: vi.fn(),
  readAgentBuilding: () => ({}),
  CREATE_AGENT_TOOL: 'create-agent',
  UPDATE_AGENT_TOOL: 'update-agent',
}));
vi.mock('../saveAgentConfig', () => ({ saveAgentConfig: m.save }));
vi.mock('./ActingOnItsOwn', () => ({
  ActingOnItsOwnSection: m.none,
  OptimizationsSection: m.none,
}));
vi.mock('./BehaviourTextDialog', () => ({ BehaviourTextDialog: m.none }));
vi.mock('./StructuredOutputDialog', () => ({ StructuredOutputDialog: m.none }));
vi.mock('./sandboxConfig', () => ({
  applySandbox: vi.fn(),
  readSandboxDraft: () => ({ sbxGitRepos: [] }),
  useSandboxRepos: () => ({}),
  useSbxGitRepos: () => ({}),
}));

import type { Agent } from '../../../../../../services/claw/clawAuthAgentTypes';
import { AgentBehaviourTabV2 } from './AgentBehaviourTabV2';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const brief = { id: 'a', label: 'Tone', content: 'Be brief.', enabled: true };
let root: Root;
const show = (promptInjections: object[]): void => {
  const agent = { slug: 'helper', config: { promptInjections } } as unknown as Agent;
  act(() => root.render(<AgentBehaviourTabV2 canEdit agent={agent} />));
};
const box = (): HTMLTextAreaElement => document.querySelector('textarea')!;
const type = (text: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
const saveButton = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Save');

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(() => act(() => root.unmount()));

it("keeps another person's label when a text is saved after it changed", () => {
  show([brief]);
  type('Be kind.');
  show([{ ...brief, label: 'Style' }]);
  act(() => saveButton()!.click());
  expect(m.save).not.toHaveBeenCalled();
  expect(m.error).toHaveBeenCalled();
  expect(box().value).toBe('Be kind.');
});

it('shows what another person saved while nothing is typed, and saves on top of it', async () => {
  show([brief]);
  const theirs = { ...brief, label: 'Style', content: 'Be polite.' };
  show([theirs]);
  expect([box().value, saveButton()]).toEqual(['Be polite.', undefined]);
  type('Be kind.');
  await act(() => {
    saveButton()!.click();
    return Promise.resolve();
  });
  expect(m.save.mock.lastCall![2]).toMatchObject({
    promptInjections: [{ ...theirs, content: 'Be kind.' }],
  });
});

it('takes no typing while a save runs', async () => {
  let done = (): void => undefined;
  m.save.mockReturnValue(new Promise<void>(resolve => (done = resolve)));
  show([brief]);
  type('Be kind.');
  act(() => saveButton()!.click());
  expect(box().readOnly).toBe(true);
  // What is saved shows at once (saveAgentConfig).
  show([{ ...brief, content: 'Be kind.' }]);
  await act(() => {
    done();
    return Promise.resolve();
  });
  expect([box().readOnly, box().value]).toEqual([false, 'Be kind.']);
});
