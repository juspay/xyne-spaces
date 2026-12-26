import { useEffect, type MutableRefObject } from 'react';
import {
  cancelArtifactAppAgentRun,
  getArtifactAppAgentRun,
  listArtifactAppAgentRuns,
  listArtifactAppAgents,
  openArtifactAppAgentRun,
  RunMismatchError,
  startArtifactAppAgentRun,
  type ArtifactAppAgent,
  type ArtifactAppAgentRun,
  type ArtifactAppRef,
  type SealedBecause,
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

interface AgentBridgeArgs {
  /** Which app this is. Both fields may be absent for a preview that has not
   *  been persisted yet — agent runs are then simply unavailable. */
  appId?: string;
  attachmentId?: string;
  /** Feature flag only. Authorization is the server's, per the caller's ACLs. */
  canInvokeAgents: boolean;
  previewRef: MutableRefObject<PreviewClientRef | null>;
  /** Shows, or with null takes away, the host's card for what this browser couldn't sign or open
   *  (ArtifactApproval). A ref, so it never re-renders the sandbox. Null where no card can show. */
  approvalRef: MutableRefObject<((need: ArtifactApprovalNeed | null) => void) | null>;
}

/** Why a key waits for the viewer: a run this browser couldn't sign, or an answer it couldn't open. */
type NeedKind = 'send' | SealedBecause;

/** What the card shows, for every key that waits; the first of NEED_ORDER any of them has. */
export interface ArtifactApprovalNeed {
  kind: NeedKind;
  /** Once approved (or to try again): sends and opens everything that waits by then. */
  go: () => Promise<void>;
  dismiss: () => void;
}

const NEED_ORDER: readonly NeedKind[] = ['send', 'unapproved', 'unavailable', 'unopenable'];

/** What the app is told in place of an answer this browser couldn't open. */
const SEALED_TEXT: Record<SealedBecause, string> = {
  unapproved: 'The agent has answered, but this device needs your approval to open the answer.',
  unavailable:
    'The agent has answered, but the answer could not be loaded. Reopen the app to try again.',
  unopenable: 'The agent has answered, but the answer cannot be opened on this device.',
};
const SEND_TEXT = 'Claw needs your approval on this device before it can run.';
/** Added where the host shows no card (an overlay). */
const APPROVE_ELSEWHERE = ' Open Ask AI to approve it.';

type RunView = HostAgentStateMessage['run'];
const IDLE_RUN: RunView = {
  runId: null,
  status: 'idle',
  output: '',
  reasoning: '',
  invocations: [],
  label: null,
  error: null,
};
const isActive = (status: string): boolean =>
  status === 'starting' || status === 'pending' || status === 'running';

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
      /**
       * Moves on when a run is started or a row is adopted. Whatever began before (a watch, a poll,
       * a read, an open) finds another turn when it comes back, and changes nothing.
       */
      turn: number;
      /** What the app sees. `starting` only while a start is under way. */
      run: RunView;
      conversationId: string | null;
      agentSlug: string | null;
      /** Aborts the watcher, never the run. */
      watcher: AbortController | null;
      /** Stop was asked while the run was starting: it is cancelled once accepted. */
      stop: boolean;
      /** What waits for the viewer, and does it (again). */
      need: { kind: NeedKind; go: () => Promise<void> } | null;
    }

    const keys = new Map<string, KeyState>();
    let agents: ArtifactAppAgent[] = [];
    let agentsLoaded = false;

    function stateFor(key: string): KeyState {
      let state = keys.get(key);
      if (!state) {
        state = {
          turn: 0,
          run: IDLE_RUN,
          conversationId: null,
          agentSlug: null,
          watcher: null,
          stop: false,
          need: null,
        };
        keys.set(key, state);
      }
      return state;
    }

    const isCurrent = (state: KeyState, turn: number): boolean => !cancelled && state.turn === turn;
    const isFollowing = (state: KeyState, turn: number): boolean =>
      isCurrent(state, turn) && isActive(state.run.status);

    function setNeed(state: KeyState, need: KeyState['need']): void {
      state.need = need;
      const waiting = [...keys.values()].flatMap(k => (k.need ? [k.need.kind] : []));
      const kind = NEED_ORDER.find(k => waiting.includes(k));
      approvalRef.current?.(kind ? { kind, go: doWaiting, dismiss: dropWaiting } : null);
    }

    /** What waits now, not when the card was shown: a dismissed or replaced one is not done. */
    async function doWaiting(): Promise<void> {
      await Promise.all([...keys.values()].flatMap(state => (state.need ? [state.need.go()] : [])));
    }

    function dropWaiting(): void {
      keys.forEach(state => (state.need = null));
      approvalRef.current?.(null);
    }

    const needText = (text: string): string =>
      approvalRef.current ? text : `${text}${APPROVE_ELSEWHERE}`;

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
      postToApp({
        source: 'xyne-artifact-host',
        v: ARTIFACT_DATA_PROTOCOL_VERSION,
        type: 'agent-state',
        runKey: key,
        available: true,
        agents,
        run: stateFor(key).run,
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
     * after a run finishes. False when the key moved on since `turn`.
     */
    async function adopt(key: string, listed: ArtifactAppAgentRun, turn: number): Promise<boolean> {
      const state = stateFor(key);
      const { run, sealed } = await openArtifactAppAgentRun({ ...ref, key }, listed);
      if (!isCurrent(state, turn)) return false;
      state.turn += 1;
      state.conversationId = run.conversationId;
      state.agentSlug = run.agentSlug;
      state.run = {
        runId: run.id,
        status: sealed ? 'failed' : run.status === 'pending' ? 'running' : run.status,
        // Never what streamed in: that can miss a window, and its citations aren't checked.
        output: run.output ?? '',
        reasoning: state.run.runId === run.id ? state.run.reasoning : '',
        invocations: capInvocations(
          Array.isArray(run.toolInvocations) ? (run.toolInvocations as unknown[]) : [],
        ),
        label: run.currentToolLabel,
        error: sealed
          ? sealed === 'unapproved'
            ? needText(SEALED_TEXT[sealed])
            : SEALED_TEXT[sealed]
          : run.error,
      };
      setNeed(state, sealed ? { kind: sealed, go: () => finalize(key) } : null);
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

      const { turn } = state;
      const controller = new AbortController();
      state.watcher = controller;

      void consumeConversationLiveStream({
        conversationId: state.conversationId,
        agentSlug: state.agentSlug,
        signal: controller.signal,
        isClosed: () => controller.signal.aborted || !isFollowing(state, turn),
        onEvent: (name, data) => {
          if (isFollowing(state, turn)) handleLiveEvent(key, name as LiveKind, data);
        },
      }).then(() => {
        // No live stream for this viewer, or it ended without a terminal event: the run may still
        // be going, so wait for its row to settle rather than report a half-written answer.
        if (!controller.signal.aborted) void pollUntilSettled(key, turn);
      });
    }

    /**
     * Poll the run's row until it leaves pending/running, then finalize. Stops when the key moves
     * on; gives up into finalize after the run-recovery horizon so the app never spins forever.
     */
    async function pollUntilSettled(key: string, turn: number): Promise<void> {
      const state = stateFor(key);
      const { runId } = state.run;
      if (!runId) return;
      const outcome = await pollRunUntilSettled({
        status: async (): Promise<string> => (await getArtifactAppAgentRun(runId)).run.status,
        watching: () => isFollowing(state, turn),
      });
      if (outcome !== 'stopped') void finalize(key, outcome === 'gave-up');
    }

    function handleLiveEvent(key: string, name: LiveKind, data: Record<string, unknown>): void {
      const state = stateFor(key);

      if (name === 'snapshot') {
        // Sent on every reconnect, without text: what already streamed in stays. `partial` is there
        // while a turn is going; without it the run finished before this watch, and no `done` follows.
        if (!data['partial']) void pollUntilSettled(key, state.turn);
        const inProgress = Array.isArray(data['inProgress'])
          ? (data['inProgress'] as unknown[])
          : [];
        if (inProgress.length) {
          state.run = { ...state.run, invocations: capInvocations(inProgress) };
        }
        postState(key);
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
          state.run = { ...state.run, output: state.run.output + text };
          postEvent(key, { kind: 'delta', text });
        }
        if (reasoning) {
          state.run = { ...state.run, reasoning: state.run.reasoning + reasoning };
          postEvent(key, { kind: 'reasoning', text: reasoning });
        }
        return;
      }

      if (name === 'label') {
        const label = typeof data['toolLabel'] === 'string' ? data['toolLabel'] : null;
        state.run = { ...state.run, label };
        postEvent(key, { kind: 'label', ...(label ? { label } : {}) });
        return;
      }

      if (name === 'invocation') {
        if (state.run.invocations.length >= MAX_AGENT_INVOCATIONS) return;
        const one = capInvocations([data['toolInvocation']]);
        if (one.length === 0) return;
        state.run = { ...state.run, invocations: [...state.run.invocations, one[0]] };
        postEvent(key, { kind: 'invocation', invocation: one[0] });
        return;
      }

      if (name === 'done') void finalize(key);
    }

    /**
     * Read the durable row and send the app the canonical outcome.
     *
     * The live `done` event carries only a status, and accumulated deltas can be
     * missing a window if the stream reconnected — so the answer always comes
     * from the run row, never from what we happened to receive.
     */
    async function finalize(key: string, gaveUp = false): Promise<void> {
      const state = stateFor(key);
      state.watcher?.abort();
      const { turn } = state;
      const { runId } = state.run;
      if (!runId) return;
      try {
        const { run } = await getArtifactAppAgentRun(runId);
        if (!isCurrent(state, turn)) return;
        if (isActive(run.status) && !gaveUp) {
          state.run = { ...state.run, status: 'running', error: null };
          setNeed(state, null);
          void pollUntilSettled(key, turn);
        } else if (isActive(run.status)) {
          throw new Error('still running');
        } else if (!(await adopt(key, run, turn))) {
          return;
        }
      } catch (err) {
        if (!isCurrent(state, turn)) return;
        const mismatch = err instanceof RunMismatchError;
        state.run = {
          ...state.run,
          status: 'failed',
          output: '',
          error: mismatch
            ? err.message
            : 'Lost track of this run. Try again, or reopen the app to check on it.',
        };
        setNeed(state, mismatch ? null : { kind: 'unavailable', go: () => finalize(key) });
      }
      postState(key);
    }

    /** Resolve everything the app needs for a key and hand it over. */
    async function attach(key: string): Promise<void> {
      const state = stateFor(key);
      const { turn } = state;
      // Every component using the key attaches: only one that finds it at rest reads the list.
      const atRest = (): boolean =>
        isCurrent(state, turn) && !isActive(state.run.status) && state.need?.kind !== 'send';
      try {
        if (!agentsLoaded) {
          const listed = await listArtifactAppAgents(ref);
          if (cancelled) return;
          agents = listed.agents;
          agentsLoaded = true;
        }
        if (atRest()) {
          const { runs } = await listArtifactAppAgentRuns(ref, key);
          const latest = runs[0];
          // Only follow a run that is still going. A finished one is complete in the row.
          if (latest && atRest() && (await adopt(key, latest, turn)) && isActive(latest.status)) {
            watch(key);
          }
        }
        if (!cancelled) postState(key);
      } catch (err) {
        if (!atRest()) return;
        const error =
          err instanceof RunMismatchError ? err.message : 'Could not load agent runs for this app.';
        postEvent(key, { kind: 'error', error });
      }
    }

    async function startRun(key: string, prompt: string, agentSlug?: string): Promise<void> {
      const state = stateFor(key);
      if (cancelled) return;
      if (isActive(state.run.status)) {
        // One run per key: the app gets back the one it has.
        postState(key);
        return;
      }
      state.turn += 1;
      state.run = { ...IDLE_RUN, status: 'starting' };
      state.stop = false;
      setNeed(state, null);

      try {
        const { run } = await startArtifactAppAgentRun({
          ...ref,
          prompt,
          key,
          ...(agentSlug ? { agentSlug } : {}),
        });
        if (cancelled) {
          if (state.stop) await cancelArtifactAppAgentRun(run.id).catch(() => undefined);
          return;
        }
        state.conversationId = run.conversationId;
        state.agentSlug = run.agentSlug;
        state.run = { ...IDLE_RUN, runId: run.id, status: 'running' };
        postEvent(key, { kind: 'accepted', runId: run.id });
        watch(key);
        if (state.stop) await cancelRun(key);
      } catch (err) {
        if (cancelled) return;
        if (state.stop) {
          state.run = { ...IDLE_RUN, status: 'cancelled' };
          postState(key);
          return;
        }
        const refused = needsApproval(err);
        const error = refused ? needText(SEND_TEXT) : describeError(err);
        state.run = { ...IDLE_RUN, status: 'failed', error };
        if (refused) setNeed(state, { kind: 'send', go: () => startRun(key, prompt, agentSlug) });
        postEvent(key, { kind: 'error', error });
      }
    }

    async function cancelRun(key: string): Promise<void> {
      const state = stateFor(key);
      const { turn } = state;
      const { runId, status } = state.run;
      if (status === 'starting') {
        state.stop = true;
        return;
      }
      if (!runId || !isActive(status)) return;
      try {
        await cancelArtifactAppAgentRun(runId);
      } catch {
        /* fall through — finalize reads the row and reports what really happened */
      }
      if (isFollowing(state, turn)) void finalize(key);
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
      keys.forEach(state => state.watcher?.abort());
      dropWaiting();
    };
  }, [appId, attachmentId, canInvokeAgents, previewRef, approvalRef]);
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
      run: IDLE_RUN,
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
      // Opened for this browser before they come here; one that couldn't be is null, never a marker.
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
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) {
    return err instanceof Error ? err.message : 'You do not have access to run this agent.';
  }
  if (status === 429) return 'Too many agent runs recently. Try again in a little while.';
  return err instanceof Error ? err.message : 'Could not start the agent.';
}
