import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MutableRefObject } from 'react';
import { HttpError } from '../../../../../../packages/xyne-claw-shared/browser/util';
import type { ArtifactApprovalNeed } from './useArtifactAgentBridge';
import type { PreviewClientRef } from './useArtifactDataBridge';

// The hook is one effect: run it at once, and keep its cleanup.
const effect = vi.hoisted(() => ({ cleanup: undefined as (() => void) | undefined }));
vi.mock('react', () => ({
  useEffect: (run: () => () => void): void => {
    effect.cleanup = run();
  },
}));
const service = vi.hoisted(() => ({
  startArtifactAppAgentRun: vi.fn(),
  getArtifactAppAgentRun: vi.fn(),
  listArtifactAppAgentRuns: vi.fn(),
  listArtifactAppAgents: vi.fn(),
  openArtifactAppAgentRun: vi.fn(),
  cancelArtifactAppAgentRun: vi.fn(),
}));
vi.mock('../../../services/claw/artifactAppAgentsService', () => service);
type Live = { onEvent: (name: string, data: Record<string, unknown>) => void };
const live = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock('../../../services/XyneAI/liveConversationStream', () => ({
  consumeConversationLiveStream: live.consume,
}));

const { useArtifactAgentBridge } = await import('./useArtifactAgentBridge');

const RUN = { id: 'run-1', conversationId: 'app_x', agentSlug: 'helper', status: 'completed' };
let posted: Array<Record<string, unknown>>;
let needs: Array<ArtifactApprovalNeed | null>;
let say: (message: Record<string, unknown>) => void;

beforeEach(() => {
  posted = [];
  needs = [];
  vi.resetAllMocks();
  const app = { postMessage: (m: Record<string, unknown>): number => posted.push(m) };
  let listener: (event: unknown) => void = () => undefined;
  vi.stubGlobal('window', {
    addEventListener: (_type: string, l: typeof listener): void => {
      listener = l;
    },
    removeEventListener: () => undefined,
  });
  say = (message): void =>
    listener({ source: app, data: { source: 'xyne-artifact', v: 1, ...message } });
  service.startArtifactAppAgentRun.mockResolvedValue({ run: RUN });
  service.getArtifactAppAgentRun.mockResolvedValue({ run: RUN });
  service.listArtifactAppAgents.mockResolvedValue({ agents: [], declared: [] });
  service.openArtifactAppAgentRun.mockResolvedValue({
    run: { ...RUN, output: 'The answer', error: null },
    sealed: false,
  });
  live.consume.mockReturnValue(new Promise(() => undefined));
  // eslint-disable-next-line react-hooks/rules-of-hooks -- `react` is the stub above
  useArtifactAgentBridge({
    appId: 'app-1',
    canInvokeAgents: true,
    previewRef: {
      current: { getClient: () => ({ iframe: { contentWindow: app } }) },
    } as unknown as MutableRefObject<PreviewClientRef | null>,
    approvalRef: { current: need => void needs.push(need) },
  });
});
afterEach(() => {
  effect.cleanup?.();
  vi.unstubAllGlobals();
});

const events = (kind: string): Array<Record<string, unknown>> =>
  posted.filter(m => m['type'] === 'agent-event' && m['kind'] === kind);
const ask = { type: 'agent-run', runKey: 'k', prompt: 'summarise' };

describe('useArtifactAgentBridge', () => {
  it('streams the opened chunks to the app, then the answer opened for this browser', async () => {
    say(ask);
    await vi.waitFor(() => expect(live.consume).toHaveBeenCalled());
    const { onEvent } = live.consume.mock.calls[0]![0] as Live;
    onEvent('delta', {
      chunks: [
        { type: 'reasoning', delta: 'hm' },
        { type: 'text', delta: 'The ' },
        { type: 'text', delta: 'ans' },
      ],
    });
    expect(events('delta')).toMatchObject([{ text: 'The ans' }]);
    expect(events('reasoning')).toMatchObject([{ text: 'hm' }]);
    onEvent('done', {});
    await vi.waitFor(() => expect(events('done')).toMatchObject([{ text: 'The answer' }]));
    expect(service.openArtifactAppAgentRun).toHaveBeenCalledWith({ appId: 'app-1', key: 'k' }, RUN);
  });

  it('asks the host to approve this browser when it cannot sign, then sends the same prompt', async () => {
    for (const refusal of [
      new HttpError(403, 'device-not-approved'),
      new Error('approval-required'),
    ]) {
      needs = [];
      service.startArtifactAppAgentRun.mockReset().mockRejectedValueOnce(refusal);
      service.startArtifactAppAgentRun.mockResolvedValue({ run: RUN });
      say(ask);
      await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'send' }));
      expect(events('error').at(-1)!['error']).toContain('needs your approval');
      const need = needs.at(-1) as Extract<ArtifactApprovalNeed, { kind: 'send' }>;
      await need.send();
      expect(needs.at(-1)).toBeNull();
      expect(service.startArtifactAppAgentRun).toHaveBeenCalledTimes(2);
      const [first, second] = service.startArtifactAppAgentRun.mock.calls;
      expect(second).toEqual(first);
      expect(events('accepted').at(-1)).toMatchObject({ runId: 'run-1' });
    }
  });

  it('shows any other failure to the app only', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(new Error('Could not start the agent.'));
    say(ask);
    await vi.waitFor(() =>
      expect(events('error')).toMatchObject([{ error: 'Could not start the agent.' }]),
    );
    expect(needs).toEqual([null]);
  });

  it('restores a finished run on attach, and says when this browser cannot open its answer', async () => {
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    say({ type: 'agent-attach', runKey: 'k' });
    await vi.waitFor(() => expect(posted).toMatchObject([{ run: { output: 'The answer' } }]));
    expect(needs).toEqual([]);
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...RUN, output: null, error: null },
      sealed: true,
    });
    say({ type: 'agent-attach', runKey: 'other' });
    await vi.waitFor(() => expect(needs).toEqual([{ kind: 'read' }]));
  });

  it('settles a run that ended before the stream listened, from its row', async () => {
    say(ask);
    await vi.waitFor(() => expect(live.consume).toHaveBeenCalled());
    const { onEvent } = live.consume.mock.calls[0]![0] as Live;
    onEvent('snapshot', { partial: { msgId: 'm', content: '' } });
    onEvent('snapshot', { runSessionId: 'session' });
    expect(service.getArtifactAppAgentRun).not.toHaveBeenCalled();

    service.getArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, status: 'running' } });
    onEvent('snapshot', { inProgress: [] });
    await vi.waitFor(() => expect(service.getArtifactAppAgentRun).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve));
    expect(events('done')).toEqual([]);

    service.getArtifactAppAgentRun.mockResolvedValue({ run: RUN });
    onEvent('snapshot', { inProgress: [] });
    await vi.waitFor(() => expect(events('done')).toMatchObject([{ text: 'The answer' }]));
    expect(posted.at(-1)).toMatchObject({ run: { status: 'completed', output: 'The answer' } });
  });

  it('keeps a run started while the agents were still being listed', async () => {
    let listed: (value: unknown) => void = () => undefined;
    service.listArtifactAppAgents.mockReturnValue(new Promise(resolve => (listed = resolve)));
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [{ ...RUN, id: 'old' }] });
    say({ type: 'agent-attach', runKey: 'k' });
    say(ask);
    await vi.waitFor(() => expect(events('accepted')).toHaveLength(1));
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...RUN, id: 'old', output: 'Old answer', error: null },
      sealed: false,
    });
    listed({ agents: [], declared: [] });
    await vi.waitFor(() =>
      expect(posted.at(-1)).toMatchObject({
        type: 'agent-state',
        run: { runId: 'run-1', status: 'running', output: '' },
      }),
    );
  });

  it('keeps a run started while an older answer was still being opened', async () => {
    let opened: (value: unknown) => void = () => undefined;
    service.openArtifactAppAgentRun.mockReturnValue(new Promise(resolve => (opened = resolve)));
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [{ ...RUN, id: 'old' }] });
    say({ type: 'agent-attach', runKey: 'k' });
    await vi.waitFor(() => expect(service.openArtifactAppAgentRun).toHaveBeenCalled());
    say(ask);
    await vi.waitFor(() => expect(events('accepted')).toHaveLength(1));
    opened({ run: { ...RUN, id: 'old', output: 'Old answer' }, sealed: false });
    await vi.waitFor(() =>
      expect(posted.at(-1)).toMatchObject({
        type: 'agent-state',
        run: { runId: 'run-1', status: 'running', output: '' },
      }),
    );
  });
});
