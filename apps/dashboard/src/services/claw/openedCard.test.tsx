// @vitest-environment jsdom
/** A card is approved only once all of its sealed texts are on it. */
import React, { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowDefinition } from '@xyne/shared';

const m = vi.hoisted(() => ({
  open: vi.fn(),
  approveBrowser: vi.fn(),
  execute: vi.fn(),
  sign: vi.fn(),
}));
vi.mock('./clawRequest', () => ({
  openClawRunText: m.open,
  clawApiRequest: vi.fn(),
  ClawApiError: Error,
}));
vi.mock('./clawDevice', () => ({
  sealedClawCreate: vi.fn(),
  approveClawDevice: m.approveBrowser,
  signedInPasskeyUser: () => ({}),
  clawToolSignature: m.sign,
  clawCardRunSignature: vi.fn(),
  clawJobSignature: vi.fn(),
  clawProofErrorText: () => null,
  ClawDeviceSigningError: class extends Error {},
}));
vi.mock('../clients/apiClient', () => ({ apiInstance: { post: m.execute } }));
vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  Event: {},
}));
vi.mock('../XyneAI/XyneAIPendingActionStore', () => ({
  getStoredPendingActionResolution: () => undefined,
  subscribeToPendingActionResolutions: () => () => undefined,
}));
vi.mock('../../components/flowUI/nodes/NodeRegistry', async () => {
  const { useFlow } = await import('../../components/flowUI/FlowContext');
  const Text = ({ node }: { node: { props: { content: string } } }): ReactElement => (
    <p>{node.props.content}</p>
  );
  const Button = ({
    node,
  }: {
    node: { props: { label: string; action: never } };
  }): ReactElement => {
    const { executeAction } = useFlow();
    return (
      <button
        onClick={() => void executeAction(node.props.action)}
        data-track-category='test'
        data-track-name='test'
      >
        {node.props.label}
      </button>
    );
  };
  return { NodeRegistry: { get: (type: string) => (type === 'button' ? Button : Text) } };
});

import { PendingActionBlock } from '../../components/Chat/XyneAISidebar/components/PendingActionBlock';
import { FlowRenderer } from '../../components/flowUI/FlowRenderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class {
  observe = (): void => undefined;
  unobserve = (): void => undefined;
  disconnect = (): void => undefined;
};
const id = `r_${'a'.repeat(24)}`;
const params = { slug: 'triage', description: `sealed:${id}` };
let root: Root;
let shut = true;
const click = (label: string): Promise<void> =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === label);
    if (!button) throw new Error(`no ${label}: ${page()}`);
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
const show = (card: ReactElement): Promise<void> =>
  act(async () => {
    root.render(card);
    await Promise.resolve();
  });
const page = (): string => document.body.textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  shut = true;
  m.open.mockImplementation((_agent: string, _conv: string, markers: string[]) =>
    Promise.resolve(shut ? markers : markers.map(() => 'Sorts tickets')),
  );
  // Approving the browser is what lets it open them.
  m.approveBrowser.mockImplementation(() => {
    shut = false;
    return Promise.resolve(null);
  });
  m.sign.mockResolvedValue('d.s.g');
  m.execute.mockResolvedValue({ data: { type: 'ack' } });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(() => act(() => root.unmount()));

describe('PendingActionBlock', () => {
  const onApprove = vi.fn();
  const onContinue = vi.fn();
  const onDecline = vi.fn();
  const card = (over: Record<string, unknown> = {}): ReactElement => (
    <PendingActionBlock
      actions={[
        { id: 'a1', serverType: 'agent-tools', tool: 'update-agent', params, ...over } as never,
      ]}
      origin={{ agent: 'helper', conversation: 'conv-1' }}
      onApprove={onApprove}
      onApproveAndContinue={onContinue}
      onDecline={onDecline}
    />
  );

  it.each([
    ['Approve', onApprove],
    ['Approve and continue', onContinue],
  ])('%s shows the texts first and runs with the next click', async (label, run) => {
    await show(card());
    await click(label);
    expect(m.approveBrowser).toHaveBeenCalledOnce();
    expect(page()).toContain('Sorts tickets');
    expect(run).not.toHaveBeenCalled();
    await click(label);
    expect(run).toHaveBeenCalledOnce();
  });

  it('runs nothing while a text stays shut, and can still be declined', async () => {
    m.approveBrowser.mockResolvedValue(null);
    await show(card());
    await click('Approve');
    await click('Approve');
    expect(page()).toContain("Couldn't open this card's text");
    expect(onApprove).not.toHaveBeenCalled();
    await click('Decline');
    expect(onDecline).toHaveBeenCalledOnce();
  });

  it('approves one without sealed texts, or with all of them open, with one click', async () => {
    await show(card({ params: { slug: 'triage' } }));
    await click('Approve');
    shut = false;
    await show(card({ id: 'a2' }));
    await click('Approve');
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(m.approveBrowser).not.toHaveBeenCalled();
  });
});

describe('FlowRenderer', () => {
  const button = (label: string, actionId: string): Record<string, unknown> => ({
    id: actionId,
    type: 'button',
    props: { label, action: { type: 'submit', actionId } },
  });
  const flow = (data: Record<string, unknown>): FlowDefinition =>
    ({
      version: '2.0',
      screenId: 's1',
      state: {
        values: {},
        errors: {},
        touched: {},
        submitting: false,
        submitted: false,
        history: [],
        loadingComponentIds: [],
      },
      components: [
        { id: 't', type: 'text', props: { content: params.description } },
        button('Go', 'approve-write'),
        button('Again', 'retry-write'),
        button('Create', 'agent-draft-approve'),
        button('No', 'decline-write'),
      ],
      data: { agentSlug: 'helper', conversationId: 'conv-1', ...data },
    }) as unknown as FlowDefinition;
  const write = {
    actionType: 'write',
    serverType: 'agent-tools',
    tool: 'update-agent',
    params: JSON.stringify(params),
  };
  const render = (data: Record<string, unknown>): Promise<void> =>
    show(
      <FlowRenderer
        flow={flow(data)}
        messageId='m1'
        conversationId='conv-1'
        onAppAction={vi.fn()}
      />,
    );

  it.each([
    ['Go', write],
    ['Again', write],
    ['Create', {}],
  ])('%s shows the texts first and sends with the next click', async (label, data) => {
    await render(data);
    await click(label);
    expect(page()).toContain('Sorts tickets');
    expect(m.execute).not.toHaveBeenCalled();
    await click(label);
    expect(m.execute).toHaveBeenCalledOnce();
  });

  it('declines while the texts are shut', async () => {
    await render(write);
    await click('No');
    expect(m.execute).toHaveBeenCalledOnce();
    expect(m.approveBrowser).not.toHaveBeenCalled();
  });
});
