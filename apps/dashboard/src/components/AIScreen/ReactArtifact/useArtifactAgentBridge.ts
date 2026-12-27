import { useEffect, type MutableRefObject } from 'react';
import {
  cancelArtifactAppAgentRun,
  getArtifactAppAgentRun,
  listArtifactAppAgentRuns,
  listArtifactAppAgents,
  openArtifactAppAgentRun,
  startArtifactAppAgentRun,
  type ArtifactAppAgent,
  type ArtifactAppAgentRun,
  type ArtifactAppRef,
} from '../../../services/claw/artifactAppAgentsService';
import { consumeConversationLiveStream } from '../../../services/XyneAI/liveConversationStream';
import { LiveDeltaChunks } from '../../../../../../packages/xyne-claw-shared/browser/transit';
import { HttpError } from '../../../../../../packages/xyne-claw-shared/browser/util';
import { hasAnyMarker } from '../../../../../../packages/xyne-claw-shared/src/text-refs';
import {
  ARTIFACT_DATA_PROTOCOL_VERSION,
  MAX_AGENT_INVOCATIONS,
  MAX_AGENT_INVOCATION_RESULT_CHARS,
  isAppArtifactMessage,
  type HostAgentEventMessage,
  type HostAgentStateMessage,
} from './artifactData.constants';
import type { PreviewClientRef } from './useArtifactDataBridge';
import { pollRunUntilSettled } from './pollRunUntilSettled';
import { ACTION_GATE_MESSAGE, actionsAllowed, type ActionGateRef } from './artifactActionGate';

interface AgentBridgeArgs {
  /** Which app this is. Both fields may be absent for a preview that has not
   *  been persisted yet — agent runs are then simply unavailable. */
  appId?: string;
  attachmentId?: string;
  /** Feature flag only. Authorization is the server's, per the caller's ACLs. */
  canInvokeAgents: boolean;
  previewRef: MutableRefObject<PreviewClientRef | null>;
  /** Shows, or with null takes away, the host's step for approving this browser (ArtifactApproval).
   *  A ref, so it never re-renders the sandbox. */
  approvalRef: MutableRefObject<((need: ArtifactApprovalNeed | null) => void) | null>;
  actionGateRef?: ActionGateRef;
}

/**
 * What this browser needs an approval for: a run it couldn't sign (`send` starts it again), or a
 * finished answer it couldn't open.
 */
export type ArtifactApprovalNeed = { kind: 'send'; send: () => Promise<void> } | { kind: 'read' };

/** Live-stream event names carrying assistant text, per conversation-bus LiveEvent. */
type LiveKind = 'snapshot' | 'delta' | 'reasoning' | 'invocation' | 'label' | 'done';

/**
 * Bridges `useXyneAgent()` in a generated app to real claw agent runs.
 *
 * Deliberately separate from `useArtifactDataBridge` rather than folded into it.
 * The two have different lifecycles — reads resolve in milliseconds and are
 * re-resolved on demand, while an agent run takes minutes and outlives the app
 * entirely — and the data bridge skips its listener altogether for an artifact
 * with no requirements, which an agent-only app would need. Both hooks pair to
 * the same iframe by `event.source` and ignore each other's message types.
 *
 * The durability rule this exists to honour: dispatch returns as soon as the run
 * is accepted, and the run continues server-side whether or not this hook is
 * still mounted. Nothing here may cancel a run on unmount — only an explicit
 * `agent-cancel` does. What unmounting stops is *watching*, not running.
 *
 * Everything lives in closure state for the same reason as the data bridge: this
 * runs inside the memoized sandbox, and React state here would remount the
 * iframe and force a re-bundle.
 */
export function useArtifactAgentBridge({
  appId,
  attachmentId,
  canInvokeAgents,
  previewRef,
  approvalRef,
  actionGateRef,
}: AgentBridgeArgs): void {
  useEffect(() => {
    if (!canInvokeAgents) {
      // Still listen, so an app that calls the hook is told it is unavailable
      // and can render a plain message instead of spinning forever.
      return attachUnavailableListener(previewRef);
    }
    if (!appId && !attachmentId) {
      return attachUnavailableListener(previewRef);
    }

    const ref: ArtifactAppRef = {
      ...(appId ? { appId } : {}),
      ...(attachmentId ? { attachmentId } : {}),
    };
    let cancelled = false;

    /** Per run key. A key is one conversation thread. */
    interface KeyState {
      /** Counts the runs started here, so an older run's late answer doesn't replace a newer run. */
      started: number;
      runId: string | null;
      conversationId: string | null;
      agentSlug: string | null;
      status: HostAgentStateMessage['run']['status'];
      output: string;
      reasoning: string;
      invocations: unknown[];
      label: string | null;
      error: string | null;
      /** Aborts the watcher, never the run. */
      watcher: AbortController | null;
      /** True once the watcher should stop; read by the stream helper. */
      watchClosed: boolean;
    }

    const keys = new Map<string, KeyState>();
    let agents: ArtifactAppAgent[] = [];
    let agentsLoaded = false;

    function stateFor(key: string): KeyState {
      let state = keys.get(key);
      if (!state) {
        state = {
          started: 0,
          runId: null,
          conversationId: null,
          agentSlug: null,
          status: 'idle',
          output: '',
          reasoning: '',
          invocations: [],
          label: null,
          error: null,
          watcher: null,
          watchClosed: true,
        };
        keys.set(key, state);
      }
      return state;
    }

    const appWindow = (): Window | null =>
      previewRef.current?.getClient()?.iframe?.contentWindow ?? null;

    function postToApp(message: HostAgentStateMessage | HostAgentEventMessage): void {
      const target = appWindow();
      if (!target) return;
      try {
        target.postMessage(message, '*');
      } catch {
        /* structured-clone failure — the app's own state simply does not advance */
      }
    }

    function postState(key: string): void {
      const state = stateFor(key);
      postToApp({
        source: 'xyne-artifact-host',
        v: ARTIFACT_DATA_PROTOCOL_VERSION,
        type: 'agent-state',
        runKey: key,
        available: true,
        agents,
        run: {
          runId: state.runId,
          status: state.status,
          output: state.output,
          reasoning: state.reasoning,
          invocations: state.invocations,
          label: state.label,
          error: state.error,
        },
      });
    }

    function postEvent(
      key: string,
      event: Omit<HostAgentEventMessage, 'source' | 'v' | 'type' | 'runKey'>,
    ): void {
      postToApp({
        source: 'xyne-artifact-host',
        v: ARTIFACT_DATA_PROTOCOL_VERSION,
        type: 'agent-event',
        runKey: key,
        ...event,
      });
    }

    /**
     * Adopt a run row into key state, its answer opened for this browser. Used on attach and
     * after a run finishes. False when the app went away, or a run was started in this key since
     * `started` was read.
     */
    async function adopt(
      key: string,
      state: KeyState,
      listed: ArtifactAppAgentRun,
      started: number,
    ): Promise<boolean> {
      const { run, sealed } = await openArtifactAppAgentRun({ ...ref, key }, listed);
      if (cancelled || state.started !== started) return false;
      if (sealed && !state.output) approvalRef.current?.({ kind: 'read' });
      state.runId = run.id;
      state.conversationId = run.conversationId;
      state.agentSlug = run.agentSlug;
      state.status = run.status === 'pending' ? 'starting' : run.status;
      state.output = run.output ?? '';
      state.error = run.error;
      state.label = run.currentToolLabel;
      state.invocations = capInvocations(
        Array.isArray(run.toolInvocations) ? (run.toolInvocations as unknown[]) : [],
      );
      return true;
    }

    /**
     * Watch a run over the live conversation stream.
     *
     * Attaching mid-run is the normal case, not the exception: the server sends a
     * Postgres snapshot first (including the answer written so far), then live
     * deltas. That is what makes a reopened app catch up.
     */
    function watch(key: string): void {
      const state = stateFor(key);
      if (!state.conversationId || !state.agentSlug) return;
      state.watcher?.abort();

      const controller = new AbortController();
      state.watcher = controller;
      state.watchClosed = false;

      void consumeConversationLiveStream({
        conversationId: state.conversationId,
        agentSlug: state.agentSlug,
        signal: controller.signal,
        isClosed: () => state.watchClosed || cancelled,
        onEvent: (name, data) => {
          if (cancelled) return;
          handleLiveEvent(key, name as LiveKind, data);
        },
      }).then(end => {
        if (cancelled || state.watchClosed || state.watcher !== controller) return;
        // No live stream for this viewer: the run may still be going, so wait
        // for its row to settle rather than report a half-written answer.
        if (end === 'unavailable') {
          void pollUntilSettled(key, controller);
          return;
        }
        // The stream ended without a terminal event (transport died, retries
        // exhausted). Never leave the app spinning — reconcile against the row,
        // which the callback has by now written whatever actually happened to.
        void finalize(key);
      });
    }

    /**
     * Poll the run's row until it leaves pending/running, then finalize. Stops
     * when the app goes away or another watch takes over the key; gives up into
     * finalize after the run-recovery horizon so the app never spins forever.
     */
    async function pollUntilSettled(key: string, controller: AbortController): Promise<void> {
      const state = stateFor(key);
      const runId = state.runId;
      if (!runId) {
        void finalize(key);
        return;
      }
      const watching = (): boolean =>
        !cancelled && state.watcher === controller && !state.watchClosed && state.runId === runId;
      const outcome = await pollRunUntilSettled({
        status: async () => (await getArtifactAppAgentRun(runId)).run.status,
        watching,
      });
      if (outcome !== 'stopped') void finalize(key);
    }

    function handleLiveEvent(key: string, name: LiveKind, data: Record<string, unknown>): void {
      const state = stateFor(key);

      if (name === 'snapshot') {
        const partial = data['partial'] as { content?: string; reasoning?: string } | undefined;
        if (partial) {
          // Sent again on every reconnect, without text: what already streamed in stays.
          state.output = partial.content || state.output;
          state.reasoning = partial.reasoning || state.reasoning;
        }
        const inProgress = Array.isArray(data['inProgress'])
          ? (data['inProgress'] as unknown[])
          : [];
        if (inProgress.length) state.invocations = capInvocations(inProgress);
        state.status = 'running';
        postState(key);
        // Neither the reply being written nor the caller's own run: it may have finished already.
        if (!partial && !data['runSessionId']) void settleIfFinished(key);
        return;
      }

      if (name === 'delta') {
        // The run's chunks, already opened (liveConversationStream); one this browser can't open is empty.
        const chunks = LiveDeltaChunks.safeParse(data).data?.chunks ?? [];
        const joined = (type: string): string =>
          chunks.map(c => (c.type === type ? (c.delta ?? '') : '')).join('');
        const text = joined('text');
        const reasoning = joined('reasoning');
        if (text) {
          state.output += text;
          postEvent(key, { kind: 'delta', text });
        }
        if (reasoning) {
          state.reasoning += reasoning;
          postEvent(key, { kind: 'reasoning', text: reasoning });
        }
        return;
      }

      if (name === 'label') {
        const label = typeof data['toolLabel'] === 'string' ? data['toolLabel'] : null;
        state.label = label;
        postEvent(key, { kind: 'label', ...(label ? { label } : {}) });
        return;
      }

      if (name === 'invocation') {
        if (state.invocations.length >= MAX_AGENT_INVOCATIONS) return;
        const one = capInvocations([data['toolInvocation']]);
        if (one.length === 0) return;
        state.invocations = [...state.invocations, one[0]];
        postEvent(key, { kind: 'invocation', invocation: one[0] });
        return;
      }

      if (name === 'done') {
        state.watchClosed = true;
        void finalize(key);
      }
    }

    /** Finalize a watched run whose row has ended: its `done` went out before this stream listened. */
    async function settleIfFinished(key: string): Promise<void> {
      const state = stateFor(key);
      const { runId, watcher } = state;
      if (!runId) return;
      const status = await getArtifactAppAgentRun(runId).then(
        ({ run }) => run.status,
        () => 'running', // unread: the stream goes on
      );
      if (cancelled || state.watchClosed || state.watcher !== watcher || state.runId !== runId)
        return;
      if (status === 'pending' || status === 'running') return;
      void finalize(key);
      watcher?.abort();
    }

    /**
     * Read the durable row and send the app the canonical outcome.
     *
     * The live `done` event carries only a status, and accumulated deltas can be
     * missing a window if the stream reconnected — so the answer always comes
     * from the run row, never from what we happened to receive.
     */
    async function finalize(key: string): Promise<void> {
      const state = stateFor(key);
      state.watchClosed = true;
      if (!state.runId) return;
      const { started } = state;
      try {
        const { run } = await getArtifactAppAgentRun(state.runId);
        if (cancelled) return;
        const streamed = state.output;
        if (!(await adopt(key, state, run, started))) return;
        state.output = state.output || streamed;
        postEvent(key, {
          kind: 'done',
          status: run.status,
          text: state.output,
          ...(run.error ? { error: run.error } : {}),
        });
        // Followed by full state, so invocations and labels settle too.
        postState(key);
      } catch {
        if (cancelled) return;
        postEvent(key, {
          kind: 'error',
          error: 'Lost track of this run. Reopen the app to check on it.',
        });
      }
    }

    /** Resolve everything the app needs for a key and hand it over. */
    async function attach(key: string): Promise<void> {
      const state = stateFor(key);
      // Read before any wait, so a run started meanwhile is not replaced by an older row.
      const { started } = state;
      try {
        if (!agentsLoaded) {
          const listed = await listArtifactAppAgents(ref);
          if (cancelled) return;
          agents = listed.agents;
          agentsLoaded = true;
        }

        const { runs } = await listArtifactAppAgentRuns(ref, key);
        if (cancelled) return;

        const latest = runs[0];
        if (latest) {
          const adopted = await adopt(key, state, latest, started);
          if (cancelled) return;
          postState(key);
          if (!adopted) return;
          // Only follow a run that is still going. A finished one is complete
          // in the row we just read.
          if (latest.status === 'pending' || latest.status === 'running') watch(key);
          return;
        }
        postState(key);
      } catch {
        if (cancelled) return;
        postEvent(key, { kind: 'error', error: 'Could not load agent runs for this app.' });
      }
    }

    async function startRun(key: string, prompt: string, agentSlug?: string): Promise<void> {
      const state = stateFor(key);
      if (!actionsAllowed(actionGateRef)) {
        postEvent(key, { kind: 'error', error: ACTION_GATE_MESSAGE });
        return;
      }
      state.started += 1;
      state.status = 'starting';
      state.output = '';
      state.reasoning = '';
      state.invocations = [];
      state.label = null;
      state.error = null;
      approvalRef.current?.(null);

      try {
        const { run } = await startArtifactAppAgentRun({
          ...ref,
          prompt,
          key,
          ...(agentSlug ? { agentSlug } : {}),
        });
        if (cancelled) return;

        state.runId = run.id;
        state.conversationId = run.conversationId;
        state.agentSlug = run.agentSlug;
        state.status = 'running';
        postEvent(key, { kind: 'accepted', runId: run.id });
        watch(key);
      } catch (err) {
        if (cancelled) return;
        state.status = 'failed';
        state.error = describeError(err);
        if (needsApproval(err)) {
          approvalRef.current?.({ kind: 'send', send: () => startRun(key, prompt, agentSlug) });
        }
        postEvent(key, { kind: 'error', error: state.error });
      }
    }

    async function cancelRun(key: string): Promise<void> {
      const state = stateFor(key);
      if (!state.runId || !actionsAllowed(actionGateRef)) return;
      try {
        await cancelArtifactAppAgentRun(state.runId);
      } catch {
        /* fall through — finalize reads the row and reports what really happened */
      }
      if (cancelled) return;
      state.watchClosed = true;
      state.watcher?.abort();
      void finalize(key);
    }

    const onMessage = (event: MessageEvent): void => {
      if (!isAppArtifactMessage(event.data)) return;
      const target = appWindow();
      if (!target || event.source !== target) return;

      const { type, runKey } = event.data;
      if (type === 'agent-attach' && runKey) {
        void attach(runKey);
        return;
      }
      if (type === 'agent-run' && runKey && event.data.prompt) {
        void startRun(runKey, event.data.prompt, event.data.agentSlug);
        return;
      }
      if (type === 'agent-cancel' && runKey) {
        void cancelRun(runKey);
      }
    };

    window.addEventListener('message', onMessage);

    return (): void => {
      cancelled = true;
      window.removeEventListener('message', onMessage);
      // Stop WATCHING every key. The runs themselves keep going server-side —
      // that is the entire point, and aborting them here would break it.
      keys.forEach(state => {
        state.watchClosed = true;
        state.watcher?.abort();
      });
    };
  }, [appId, attachmentId, canInvokeAgents, previewRef, approvalRef, actionGateRef]);
}

/**
 * This browser has no approved Claw device to sign the run with (the device client's HttpError),
 * or Claw refused its signature (claw-auth's `approval-required`).
 */
function needsApproval(err: unknown): boolean {
  return err instanceof HttpError || (err instanceof Error && err.message === 'approval-required');
}

/**
 * Tell an app that agent runs are off, so it renders a message rather than
 * waiting on state that will never arrive.
 */
function attachUnavailableListener(
  previewRef: MutableRefObject<PreviewClientRef | null>,
): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (!isAppArtifactMessage(event.data)) return;
    const target = previewRef.current?.getClient()?.iframe?.contentWindow ?? null;
    if (!target || event.source !== target) return;
    const { type, runKey } = event.data;
    if (type !== 'agent-attach' && type !== 'agent-run') return;

    const message: HostAgentStateMessage = {
      source: 'xyne-artifact-host',
      v: ARTIFACT_DATA_PROTOCOL_VERSION,
      type: 'agent-state',
      runKey: runKey ?? 'default',
      available: false,
      agents: [],
      run: {
        runId: null,
        status: 'idle',
        output: '',
        reasoning: '',
        invocations: [],
        label: null,
        error: null,
      },
    };
    try {
      target.postMessage(message, '*');
    } catch {
      /* nothing useful to do */
    }
  };

  window.addEventListener('message', onMessage);
  return (): void => window.removeEventListener('message', onMessage);
}

/**
 * Bound what crosses postMessage. Tool results can be entire result sets, and
 * everything here is structured-cloned into the iframe, so an agent with a long
 * tool loop would otherwise stall the app it is reporting to.
 */
function capInvocations(invocations: unknown[]): unknown[] {
  return invocations
    .filter(isRenderableInvocation)
    .slice(0, MAX_AGENT_INVOCATIONS)
    .map(invocation => {
      // Sealed arguments, results and citations are markers the app can't open: it gets the call without them.
      const record = Object.fromEntries(
        Object.entries(invocation as Record<string, unknown>).map(([k, v]) => [
          k,
          hasAnyMarker(v) ? null : v,
        ]),
      );
      const result = record['result'];
      if (typeof result !== 'string' || result.length <= MAX_AGENT_INVOCATION_RESULT_CHARS) {
        return record;
      }
      return {
        ...record,
        result: `${result.slice(0, MAX_AGENT_INVOCATION_RESULT_CHARS)}…`,
        truncated: true,
      };
    });
}

/**
 * Drop the runtime's own plumbing calls. Mirrors the same filter the /live route
 * applies before showing invocations in chat — these are not work the user asked
 * for and reading them as such is misleading.
 */
function isRenderableInvocation(invocation: unknown): boolean {
  if (!invocation || typeof invocation !== 'object') return false;
  const { toolName, args } = invocation as { toolName?: string; args?: unknown };
  if (toolName === 'internal-follow-up-diagnostics') return false;
  if (toolName !== 'ask-user-question') return true;
  return (
    !args ||
    typeof args !== 'object' ||
    (args as { purpose?: string }).purpose !== 'follow_up_suggestions'
  );
}

function describeError(err: unknown): string {
  if (needsApproval(err)) return 'Claw needs your approval on this device before it can run.';
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) {
    return err instanceof Error ? err.message : 'You do not have access to run this agent.';
  }
  if (status === 429) return 'Too many agent runs recently. Try again in a little while.';
  return err instanceof Error ? err.message : 'Could not start the agent.';
}
