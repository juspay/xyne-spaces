// @vitest-environment jsdom
import { act, useRef, type MutableRefObject, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PreviewClientRef } from './useArtifactDataBridge';

const approve = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
vi.mock('../../../services/claw/clawDevice', () => ({
  approveClawDevice: approve,
  isDesktopApp: (): boolean => false,
}));
vi.mock('../../../hooks/useClawDevices', () => ({ useClawBrowserApproved: (): boolean => true }));
vi.mock('../../../providers/AuthProvider', () => ({ useAuthContext: () => ({ user: null }) }));
vi.mock('../../ui/WorkspaceLink', () => ({ Link: (): null => null }));
vi.mock('../../ClawDeviceApproval/ApproveInBrowser', () => ({
  ApproveInBrowser: (): null => null,
}));
const service = vi.hoisted(() => ({
  getArtifactAppAgentRun: vi.fn(),
  listArtifactAppAgentRuns: vi.fn(),
  listArtifactAppAgents: vi.fn(),
  openArtifactAppAgentRun: vi.fn(),
}));
vi.mock('../../../services/claw/artifactAppAgentsService', async importOriginal => ({
  ...(await importOriginal<object>()),
  ...service,
}));

vi.mock('../../../services/XyneAI/liveConversationStream', () => ({
  consumeConversationLiveStream: vi.fn(),
}));

const { ArtifactApproval } = await import('./ArtifactApproval');
const { useArtifactAgentBridge } = await import('./useArtifactAgentBridge');

it('can be approved again when the answer is refused again after an approval', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const run = { id: 'run-1', conversationId: 'app_x', agentSlug: 'helper', status: 'completed' };
  const refused = { run: { ...run, output: null, error: null }, sealed: 'unapproved' };
  service.listArtifactAppAgents.mockResolvedValue({ agents: [], declared: [] });
  service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [run] });
  service.getArtifactAppAgentRun.mockResolvedValue({ run });
  service.openArtifactAppAgentRun
    .mockResolvedValueOnce(refused)
    .mockResolvedValueOnce(refused)
    .mockResolvedValue({ run: { ...run, output: 'The answer', error: null } });

  const app = { postMessage: vi.fn() };
  const preview = {
    current: { getClient: () => ({ iframe: { contentWindow: app } }) },
  } as unknown as MutableRefObject<PreviewClientRef | null>;
  function Host(): ReactElement {
    const approvalRef = useRef(null);
    useArtifactAgentBridge({
      appId: 'app-1',
      canInvokeAgents: true,
      previewRef: preview,
      approvalRef,
    });
    return <ArtifactApproval approvalRef={approvalRef} />;
  }
  const page = document.createElement('div');
  const root = createRoot(page);
  await act(() => Promise.resolve(root.render(<Host />)));

  const data = { source: 'xyne-artifact', v: 1, type: 'agent-attach', runKey: 'k' };
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('message'), { source: app, data }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const button = (): HTMLButtonElement | undefined =>
    [...page.querySelectorAll('button')].find(b => b.textContent === 'Approve this browser');
  for (let approvals = 1; approvals <= 2; approvals += 1) {
    expect(button()?.disabled).toBe(false);
    await act(async () => {
      button()!.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(approve).toHaveBeenCalledTimes(approvals);
  }
  expect(page.textContent).toBe('');
  expect(app.postMessage.mock.lastCall![0]).toMatchObject({
    run: { status: 'completed', output: 'The answer' },
  });
  await act(() => Promise.resolve(root.unmount()));
});
