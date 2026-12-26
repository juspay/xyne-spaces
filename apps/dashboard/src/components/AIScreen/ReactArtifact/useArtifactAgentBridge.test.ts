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
vi.mock('../../../services/claw/artifactAppAgentsService', async importOriginal => ({
  ...(await importOriginal<object>()),
  ...service,
}));
type Live = { onEvent: (name: string, data: Record<string, unknown>) => void };
const live = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock('../../../services/XyneAI/liveConversationStream', () => ({
  consumeConversationLiveStream: live.consume,
}));

const { useArtifactAgentBridge } = await import('./useArtifactAgentBridge');
const { RunMismatchError } = await import('../../../services/claw/artifactAppAgentsService');

const RUN = { id: 'run-1', conversationId: 'app_x', agentSlug: 'helper', status: 'completed' };
let posted: Array<Record<string, unknown>>;
let needs: Array<ArtifactApprovalNeed | null>;
let say: (message: Record<string, unknown>) => void;
let approvalRef: { current: ((need: ArtifactApprovalNeed | null) => void) | null };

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
  });
  live.consume.mockReturnValue(new Promise(() => undefined));
  approvalRef = { current: need => void needs.push(need) };
  // eslint-disable-next-line react-hooks/rules-of-hooks -- `react` is the stub above
  useArtifactAgentBridge({
    appId: 'app-1',
    canInvokeAgents: true,
    previewRef: {
      current: { getClient: () => ({ iframe: { contentWindow: app } }) },
    } as unknown as MutableRefObject<PreviewClientRef | null>,
    approvalRef,
  });
});
afterEach(() => {
  effect.cleanup?.();
  vi.unstubAllGlobals();
});

const events = (kind: string): Array<Record<string, unknown>> =>
  posted.filter(m => m['type'] === 'agent-event' && m['kind'] === kind);
/** The run as the app last got it whole. */
const shown = (runKey = 'k'): unknown =>
  posted.filter(m => m['type'] === 'agent-state' && m['runKey'] === runKey).at(-1)?.['run'];
const ask = { type: 'agent-run', runKey: 'k', prompt: 'summarise' };
const attach = { type: 'agent-attach', runKey: 'k' };
const unapproved = new HttpError(403, 'device-not-approved');
/** The live stream the bridge opened last. */
const stream = (): Live => live.consume.mock.calls.at(-1)![0] as Live;
const started = (n = 1): Promise<void> =>
  vi.waitFor(() => expect(events('accepted')).toHaveLength(n));
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>(done => (resolve = done));
  return { promise, resolve };
}

describe('useArtifactAgentBridge', () => {
  it('streams the opened chunks to the app, then the answer opened for this browser', async () => {
    say(ask);
    await started();
    const { onEvent } = stream();
    onEvent('delta', {
      chunks: [
        { type: 'reasoning', delta: 'hm' },
        { type: 'text', delta: 'The ' },
        { type: 'text', delta: 'ans' },
      ],
    });
    expect(events('delta')).toMatchObject([{ text: 'The ans' }]);
    expect(events('reasoning')).toMatchObject([{ text: 'hm' }]);
    onEvent('snapshot', { partial: { content: '' } });
    expect(shown()).toMatchObject({ status: 'running', output: 'The ans', reasoning: 'hm' });
    onEvent('done', {});
    await vi.waitFor(() =>
      expect(shown()).toMatchObject({ status: 'completed', output: 'The answer', error: null }),
    );
    expect(service.openArtifactAppAgentRun).toHaveBeenCalledWith({ appId: 'app-1', key: 'k' }, RUN);
  });

  it('gives an empty answer as empty, whatever streamed in before it', async () => {
    service.openArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, output: '', error: null } });
    say(ask);
    await started();
    stream().onEvent('delta', { chunks: [{ type: 'text', delta: 'The ans' }] });
    stream().onEvent('done', {});
    await vi.waitFor(() => expect(shown()).toMatchObject({ status: 'completed', output: '' }));
  });

  it('never gives streamed text as an answer it cannot open; opens it once approved', async () => {
    service.openArtifactAppAgentRun.mockResolvedValueOnce({
      run: { ...RUN, output: null, error: null },
      sealed: 'unapproved',
    });
    say(ask);
    await started();
    stream().onEvent('delta', { chunks: [{ type: 'text', delta: 'The ans' }] });
    stream().onEvent('done', {});
    await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'unapproved' }));
    expect(shown()).toMatchObject({
      status: 'failed',
      output: '',
      error: expect.stringContaining('needs your approval') as string,
    });
    await needs.at(-1)!.go();
    expect(shown()).toMatchObject({ status: 'completed', output: 'The answer', error: null });
    expect(needs.at(-1)).toBeNull();
  });

  it('offers to try again, not to approve, when the answer or its row cannot be loaded', async () => {
    say(ask);
    await started();
    service.openArtifactAppAgentRun.mockResolvedValueOnce({
      run: { ...RUN, output: null, error: null },
      sealed: 'unavailable',
    });
    stream().onEvent('done', {});
    await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'unavailable' }));
    service.getArtifactAppAgentRun.mockRejectedValueOnce(new Error('offline'));
    await needs.at(-1)!.go();
    expect(needs.at(-1)).toMatchObject({ kind: 'unavailable' });
    expect(shown()).toMatchObject({ status: 'failed', output: '' });
    await needs.at(-1)!.go();
    expect(shown()).toMatchObject({ status: 'completed', output: 'The answer' });
  });

  it('asks the host to approve this browser when it cannot sign, then sends the same prompt', async () => {
    for (const refusal of [unapproved, new Error('approval-required')]) {
      needs = [];
      service.startArtifactAppAgentRun.mockReset().mockRejectedValueOnce(refusal);
      service.startArtifactAppAgentRun.mockResolvedValue({ run: RUN });
      say(ask);
      await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'send' }));
      expect(events('error').at(-1)!['error']).toContain('needs your approval');
      await needs.at(-1)!.go();
      expect(needs.at(-1)).toBeNull();
      expect(service.startArtifactAppAgentRun).toHaveBeenCalledTimes(2);
      const [first, second] = service.startArtifactAppAgentRun.mock.calls;
      expect(second).toEqual(first);
      expect(events('accepted').at(-1)).toMatchObject({ runId: 'run-1' });
      stream().onEvent('done', {});
      await vi.waitFor(() => expect(shown()).toMatchObject({ status: 'completed' }));
    }
  });

  it('sends nothing when the approval ends after the app closed or the card was dismissed', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(unapproved);
    for (const leave of [(): void => needs.at(-1)!.dismiss(), (): void => effect.cleanup!()]) {
      service.startArtifactAppAgentRun.mockClear();
      say(ask);
      await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'send' }));
      const { go } = needs.at(-1)!;
      leave();
      expect(needs.at(-1)).toBeNull();
      await go();
      expect(service.startArtifactAppAgentRun).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps what waits for each key, a send first, and sends them all once approved', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(unapproved);
    say(ask);
    say({ ...ask, runKey: 'j', prompt: 'other' });
    await vi.waitFor(() => expect(events('error')).toHaveLength(2));
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...RUN, output: null, error: null },
      sealed: 'unapproved',
    });
    say({ ...attach, runKey: 'old' });
    // The key that waits to send isn't given its older run.
    say(attach);
    await settle();
    expect(shown()).toMatchObject({ status: 'failed', runId: null });
    expect(needs.at(-1)).toMatchObject({ kind: 'send' });

    service.startArtifactAppAgentRun.mockClear().mockResolvedValue({ run: RUN });
    needs = [];
    say(ask);
    await started();
    // It stays up, for the other key, once this one is accepted.
    expect(needs).toMatchObject([{ kind: 'send' }, { kind: 'send' }]);
    await needs.at(-1)!.go();
    expect(service.startArtifactAppAgentRun.mock.calls.map(([sent]) => sent as object)).toEqual([
      { appId: 'app-1', key: 'k', prompt: 'summarise' },
      { appId: 'app-1', key: 'j', prompt: 'other' },
    ]);
  });

  it('tells an app without a card where to approve', async () => {
    approvalRef.current = null;
    service.startArtifactAppAgentRun.mockRejectedValue(unapproved);
    say(ask);
    await vi.waitFor(() => expect(events('error')).toHaveLength(1));
    expect(events('error')[0]!['error']).toContain('Send a message in Ask AI to approve it');

    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    for (const [sealed, told] of [
      ['unapproved', true],
      ['unavailable', false],
    ] as const) {
      service.openArtifactAppAgentRun.mockResolvedValue({
        run: { ...RUN, output: null, error: null },
        sealed,
      });
      say({ ...attach, runKey: sealed });
      await vi.waitFor(() => expect(shown(sealed)).toMatchObject({ status: 'failed' }));
      expect(String((shown(sealed) as { error: unknown }).error).includes('Ask AI')).toBe(told);
    }
  });

  it('says when Claw could not be reached', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(new TypeError('Failed to fetch'));
    say(ask);
    await vi.waitFor(() =>
      expect(events('error')).toMatchObject([
        { error: "Couldn't reach Claw. Check your connection and try again." },
      ]),
    );
  });

  it('shows any other failure to the app only', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(new Error('Could not start the agent.'));
    say(ask);
    await vi.waitFor(() =>
      expect(events('error')).toMatchObject([{ error: 'Could not start the agent.' }]),
    );
    expect(needs.filter(Boolean)).toEqual([]);
  });

  it('starts one run per key at a time, and a second click leaves the first as it is', async () => {
    const accepted = deferred<unknown>();
    service.startArtifactAppAgentRun.mockReturnValue(accepted.promise);
    say(ask);
    say(ask);
    expect(shown()).toMatchObject({ status: 'starting' });
    accepted.resolve({ run: RUN });
    await started();
    say(ask);
    expect(shown()).toMatchObject({ status: 'running', runId: 'run-1' });
    expect(service.startArtifactAppAgentRun).toHaveBeenCalledTimes(1);
    expect(events('error')).toEqual([]);
  });

  it('restores a finished run on attach', async () => {
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    say(attach);
    await vi.waitFor(() => expect(shown()).toMatchObject({ output: 'The answer' }));
    expect(live.consume).not.toHaveBeenCalled();
  });

  it('keeps a run started at any step of an attach', async () => {
    const old = { ...RUN, id: 'old' };
    const steps = {
      listArtifactAppAgents: { agents: [], declared: [] },
      listArtifactAppAgentRuns: { runs: [old] },
      openArtifactAppAgentRun: { run: { ...old, output: 'Old answer', error: null } },
    };
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [old] });
    let n = 0;
    for (const [step, value] of Object.entries(steps)) {
      const runKey = `k${(n += 1)}`;
      const waiting = deferred<unknown>();
      const mock = service[step as keyof typeof steps];
      mock.mockClear().mockReturnValueOnce(waiting.promise);
      say({ ...attach, runKey });
      await vi.waitFor(() => expect(mock).toHaveBeenCalled());
      say({ ...ask, runKey });
      await started(n);
      waiting.resolve(value);
      await settle();
      expect(shown(runKey)).toMatchObject({ runId: 'run-1', status: 'running', output: '' });
    }
  });

  it('does not show an earlier answer in the run started after it', async () => {
    say(ask);
    await started();
    const first = stream();
    const opening = deferred<unknown>();
    service.openArtifactAppAgentRun.mockReturnValueOnce(opening.promise);
    first.onEvent('done', {});
    await vi.waitFor(() => expect(service.openArtifactAppAgentRun).toHaveBeenCalled());
    // A second `done` opens the answer before the first one's opening ends; then the next run starts.
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...RUN, output: 'The answer', error: null },
    });
    first.onEvent('done', {});
    await vi.waitFor(() => expect(shown()).toMatchObject({ status: 'completed' }));
    service.startArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, id: 'run-2' } });
    say(ask);
    first.onEvent('delta', { chunks: [{ type: 'text', delta: 'late' }] });
    first.onEvent('done', {});
    opening.resolve({ run: { ...RUN, output: 'The answer', error: null } });
    await started(2);
    await settle();
    expect(events('delta')).toEqual([]);
    say(attach);
    await vi.waitFor(() =>
      expect(shown()).toMatchObject({ runId: 'run-2', status: 'running', output: '' }),
    );
  });

  it('cancels a run stopped while it was starting, also when the app closed meanwhile', async () => {
    service.cancelArtifactAppAgentRun.mockResolvedValue({ status: 'cancelled' });
    for (const leave of [(): void => undefined, (): void => effect.cleanup!()]) {
      service.cancelArtifactAppAgentRun.mockClear();
      const accepted = deferred<unknown>();
      service.startArtifactAppAgentRun.mockReturnValueOnce(accepted.promise);
      say(ask);
      say({ type: 'agent-cancel', runKey: 'k' });
      leave();
      expect(service.cancelArtifactAppAgentRun).not.toHaveBeenCalled();
      accepted.resolve({ run: { ...RUN, id: 'run-3' } });
      await vi.waitFor(() =>
        expect(service.cancelArtifactAppAgentRun.mock.calls).toEqual([['run-3']]),
      );
      await settle();
    }
  });

  it('ends as cancelled, with nothing to approve, when a stopped start is refused', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(unapproved);
    say(ask);
    say({ type: 'agent-cancel', runKey: 'k' });
    await vi.waitFor(() => expect(shown()).toMatchObject({ status: 'cancelled', error: null }));
    expect(needs.filter(Boolean)).toEqual([]);
    expect(events('error')).toEqual([]);
  });

  it('shows the run a busy key has, and cancels it when stop was asked', async () => {
    const busy = Object.assign(new Error('This app is already running an agent.'), { status: 409 });
    const running = { ...RUN, id: 'other-tab', status: 'running' };
    service.startArtifactAppAgentRun.mockRejectedValue(busy);
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [running] });
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...running, output: null, error: null },
    });
    service.cancelArtifactAppAgentRun.mockResolvedValue({ status: 'cancelled' });
    say(ask);
    await vi.waitFor(() =>
      expect(shown()).toMatchObject({ status: 'running', runId: 'other-tab' }),
    );
    expect(live.consume).toHaveBeenCalledTimes(1);
    expect(events('error')).toEqual([]);
    say({ ...ask, runKey: 'j' });
    say({ type: 'agent-cancel', runKey: 'j' });
    await vi.waitFor(() =>
      expect(service.cancelArtifactAppAgentRun.mock.calls).toEqual([['other-tab']]),
    );

    // Refused for another reason (nothing is running): the reason is shown.
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    say({ ...ask, runKey: 'i' });
    await vi.waitFor(() => expect(events('error')).toMatchObject([{ error: busy.message }]));
  });

  it('keeps a stop for a run that is still starting in another tab, also when the app closed', async () => {
    const refused = (status: number): Error => Object.assign(new Error('no'), { status });
    const starting = { ...RUN, id: 'other-tab', status: 'pending', sessionId: null };
    service.startArtifactAppAgentRun.mockRejectedValue(refused(409));
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [starting] });
    service.openArtifactAppAgentRun.mockResolvedValue({
      run: { ...starting, output: null, error: null },
    });
    vi.useFakeTimers();
    try {
      for (const [runKey, leave] of [
        ['open', (): void => undefined],
        ['closed', (): void => effect.cleanup!()],
      ] as const) {
        service.cancelArtifactAppAgentRun.mockReset().mockRejectedValueOnce(refused(409));
        service.cancelArtifactAppAgentRun.mockResolvedValue({ status: 'cancelled' });
        service.getArtifactAppAgentRun.mockResolvedValue({ run: starting });
        say({ ...ask, runKey });
        await vi.advanceTimersByTimeAsync(0);
        expect(shown(runKey)).toMatchObject({ status: 'running', runId: 'other-tab' });
        say({ type: 'agent-cancel', runKey });
        await vi.advanceTimersByTimeAsync(0);
        leave();
        // Asked again while it still starts, then while claw can't be reached.
        service.cancelArtifactAppAgentRun.mockRejectedValueOnce(refused(409));
        service.cancelArtifactAppAgentRun.mockRejectedValueOnce(refused(502));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(service.cancelArtifactAppAgentRun).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(service.cancelArtifactAppAgentRun).toHaveBeenCalledTimes(4);
        service.getArtifactAppAgentRun.mockResolvedValue({
          run: { ...starting, status: 'cancelled', sessionId: 's-1' },
        });
        await vi.advanceTimersByTimeAsync(20_000);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a followed run did not start when its row is gone', async () => {
    say(ask);
    await started();
    for (const status of [404, 403]) {
      service.getArtifactAppAgentRun.mockRejectedValue(Object.assign(new Error('no'), { status }));
      vi.useFakeTimers();
      try {
        stream().onEvent('snapshot', {});
        await vi.advanceTimersByTimeAsync(2_000);
        expect(shown()).toMatchObject({
          status: 'failed',
          error: 'This run did not start. Try again.',
        });
        expect(needs.at(-1)).toBeNull();
        say(ask);
        await vi.advanceTimersByTimeAsync(0);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('keeps the card while the app asks again, and sends the newer prompt once approved', async () => {
    service.startArtifactAppAgentRun.mockRejectedValue(unapproved);
    say(ask);
    await vi.waitFor(() => expect(needs.at(-1)).toMatchObject({ kind: 'send' }));
    needs = [];
    say({ ...ask, prompt: 'newer' });
    await vi.waitFor(() => expect(events('error')).toHaveLength(2));
    expect(needs).toMatchObject([
      { kind: 'send', round: 0 },
      { kind: 'send', round: 0 },
    ]);

    // One that fails otherwise isn't kept: it may have been accepted.
    service.startArtifactAppAgentRun.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    say({ ...ask, prompt: 'unsure' });
    await vi.waitFor(() => expect(events('error')).toHaveLength(3));
    expect(needs.at(-1)).toBeNull();
    say({ ...ask, prompt: 'newer' });
    await vi.waitFor(() => expect(events('error')).toHaveLength(4));

    // Approved while a third one is on its way, signed before that.
    const answer = deferred<void>();
    service.startArtifactAppAgentRun
      .mockReset()
      .mockImplementationOnce(() => answer.promise.then(() => Promise.reject(unapproved)))
      .mockResolvedValue({ run: RUN });
    say({ ...ask, prompt: 'third' });
    await needs.at(-1)!.go();
    answer.resolve();
    await started();
    expect(
      service.startArtifactAppAgentRun.mock.calls.map(
        ([sent]) => (sent as { prompt: string }).prompt,
      ),
    ).toEqual(['third', 'third']);
    expect(needs.at(-1)).toBeNull();
  });

  it('leaves the next run alone when an old poll comes back', async () => {
    say(ask);
    await started();
    vi.useFakeTimers();
    try {
      const old = deferred<unknown>();
      service.getArtifactAppAgentRun.mockReturnValueOnce(old.promise);
      const first = stream();
      first.onEvent('snapshot', {});
      await vi.advanceTimersByTimeAsync(2_000);
      expect(service.getArtifactAppAgentRun).toHaveBeenCalledTimes(1);
      first.onEvent('done', {});
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toMatchObject({ status: 'completed' });
      service.startArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, id: 'run-2' } });
      say(ask);
      await vi.advanceTimersByTimeAsync(0);
      expect(events('accepted')).toHaveLength(2);
      service.getArtifactAppAgentRun.mockClear();
      old.resolve({ run: RUN });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(service.getArtifactAppAgentRun).not.toHaveBeenCalled();
      expect((live.consume.mock.calls.at(-1)![0] as { signal: AbortSignal }).signal.aborted).toBe(
        false,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls a run once, however many reconnects ask, and gives up in the end', async () => {
    service.getArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, status: 'running' } });
    say(ask);
    await started();
    vi.useFakeTimers();
    try {
      stream().onEvent('snapshot', {});
      stream().onEvent('snapshot', {});
      await vi.advanceTimersByTimeAsync(2_000);
      expect(service.getArtifactAppAgentRun).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(shown()).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('Lost track of this run') as string,
      });
      expect(needs.at(-1)).toMatchObject({ kind: 'unavailable' });
      service.getArtifactAppAgentRun.mockResolvedValue({ run: RUN });
      await needs.at(-1)!.go();
      expect(shown()).toMatchObject({ status: 'completed', output: 'The answer' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('finishes a run that ended before the live stream was joined', async () => {
    say(ask);
    await started();
    vi.useFakeTimers();
    try {
      stream().onEvent('snapshot', {});
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown()).toMatchObject({ status: 'completed', output: 'The answer' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('finalizes a run whose end the live stream missed, however long it took', async () => {
    vi.useFakeTimers();
    try {
      service.getArtifactAppAgentRun.mockResolvedValue({ run: { ...RUN, status: 'running' } });
      say(ask);
      await vi.advanceTimersByTimeAsync(40 * 60_000);
      expect(service.getArtifactAppAgentRun).toHaveBeenCalledTimes(40);
      expect(events('error')).toEqual([]);
      service.getArtifactAppAgentRun.mockResolvedValue({ run: RUN });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(shown()).toMatchObject({ status: 'completed', output: 'The answer' });
      service.getArtifactAppAgentRun.mockClear();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(service.getArtifactAppAgentRun).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the stream again when an end comes while the row still says running', async () => {
    service.getArtifactAppAgentRun.mockResolvedValueOnce({ run: { ...RUN, status: 'running' } });
    say(ask);
    await started();
    vi.useFakeTimers();
    try {
      stream().onEvent('done', {});
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toMatchObject({ status: 'running' });
      expect(live.consume).toHaveBeenCalledTimes(2);
      stream().onEvent('done', {});
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toMatchObject({ status: 'completed', output: 'The answer' });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why when the listed run isn't this app's, and shows none of it", async () => {
    service.listArtifactAppAgentRuns.mockResolvedValue({ runs: [RUN] });
    service.openArtifactAppAgentRun.mockRejectedValue(new RunMismatchError());
    say(attach);
    await vi.waitFor(() =>
      expect(events('error')).toMatchObject([
        { error: expect.stringContaining("doesn't match this app") as string },
      ]),
    );
    expect(live.consume).not.toHaveBeenCalled();
  });
});
