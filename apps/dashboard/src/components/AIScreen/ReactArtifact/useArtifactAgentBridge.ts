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
  /** Another one after each `go`: what still waits then gets a fresh card. */
  round: number;
  /** Once approved (or to try again): sends and opens everything that waits by then. */
  go: () => Promise<void>;
  dismiss: () => void;
}

const NEED_ORDER: readonly NeedKind[] = ['send', 'unapproved', 'unavailable', 'unopenable'];

/** What the app is told in place of an answer; `send`, of a run that wasn't started. */
const NEED_TEXT: Record<NeedKind, string> = {
  send: 'Claw needs your approval on this device before it can run.',
  unapproved: 'The agent has answered, but this device needs your approval to open the answer.',
  unavailable:
    'The agent has answered, but the answer could not be loaded. Reopen the app to try again.',
  unopenable: 'The agent has answered, but the answer cannot be opened on this device.',
};
/** Added to a need for approval where the host shows no card (an overlay). */
const APPROVE_ELSEWHERE = ' Send a message in Ask AI to approve it, then try again here.';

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

/** How often a followed run's row is read while its live stream is up. */
const CHECK_ROW_MS = 60_000;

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
      /** The turn whose row is being polled: one loop per turn. */
      polling: number | null;
      /** Stop was asked before the run could be cancelled: it is as soon as it can. */
      stop: boolean;
      /** What waits for the viewer, and does it (again). */
      need: { kind: NeedKind; go: () => Promise<void> } | null;
    }

    const keys = new Map<string, KeyState>();
    let agents: ArtifactAppAgent[] = [];
    let agentsLoaded = false;
    let round = 0;

    function stateFor(key: string): KeyState {
      let state = keys.get(key);
      if (!state) {
        state = {
          turn: 0,
          run: IDLE_RUN,
          conversationId: null,
          agentSlug: null,
          watcher: null,
          polling: null,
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
      approvalRef.current?.(kind ? { kind, round, go: doWaiting, dismiss: dropWaiting } : null);
    }

    /**
     * What waits now, not when the card was shown: a dismissed or replaced one is not done.
     */
    async function doWaiting(): Promise<void> {
      const waiting = [...keys.values()].flatMap(state => (state.need ? [state.need] : []));
      dropWaiting();
      round += 1;
      await Promise.all(waiting.map(need => need.go()));
    }

    function dropWaiting(): void {
      keys.forEach(state => (state.need = null));
      approvalRef.current?.(null);
    }

    const needText = (kind: NeedKind): string => {
      const approve = kind === 'send' || kind === 'unapproved';
      return `${NEED_TEXT[kind]}${approve && !approvalRef.current ? APPROVE_ELSEWHERE : ''}`;
    };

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
        error: sealed ? needText(sealed) : run.error,
      };
      setNeed(state, sealed ? { kind: sealed, go: () => finalize(key) } : null);
      return true;
    }

    /**
     * Watch a run over the live conversation stream.
     *
     * Attaching mid-run is the normal case, not the exception: the server sends a
     * Postgres snapshot first (the tool calls so far, no answer text), then live
     * deltas. A reopened app shows the text from there on, and the whole answer at the end.
     */
    function watch(key: string): void {
      const state = stateFor(key);
      if (!state.conversationId || !state.agentSlug) return;
      state.watcher?.abort();

      const { turn } = state;
      const controller = new AbortController();
      state.watcher = controller;
      // The stream can miss the run's end, so its row is read now and then too.
      const check = setInterval(() => void checkRow(key, turn), CHECK_ROW_MS);
      controller.signal.addEventListener('abort', () => clearInterval(check));

      void consumeConversationLiveStream({
        conversationId: state.conversationId,
        agentSlug: state.agentSlug,
        signal: controller.signal,
        isClosed: () => controller.signal.aborted,
        onEvent: (name, data) => {
          if (isFollowing(state, turn)) handleLiveEvent(key, name as LiveKind, data);
        },
      }).then(() => {
        clearInterval(check);
        // No live stream for this viewer, or it ended without a terminal event: the run may still
        // be going, so wait for its row to settle rather than report a half-written answer.
        if (!controller.signal.aborted) void pollUntilSettled(key, turn);
      });
    }

    /** Finalize a run whose row has settled; anything else is left to the stream. */
    async function checkRow(key: string, turn: number): Promise<void> {
      const state = stateFor(key);
      const { runId } = state.run;
      if (!runId || state.polling === turn || isHidden()) return;
      const status = await getArtifactAppAgentRun(runId).then(
        ({ run }) => run.status,
        (err: unknown) => (isGone(err) ? 'gone' : null),
      );
      if (status && !isActive(status) && isFollowing(state, turn)) void finalize(key);
    }

    /**
     * Poll the run's row until it leaves pending/running, then finalize. Once per turn; stops when
     * the key moves on; gives up into finalize after the run-recovery horizon so the app never spins forever.
     */
    async function pollUntilSettled(key: string, turn: number): Promise<void> {
      const state = stateFor(key);
      const { runId } = state.run;
      if (!runId || state.polling === turn) return;
      state.polling = turn;
      const outcome = await pollRunUntilSettled({
        status: async () => {
          try {
            const { run } = await getArtifactAppAgentRun(runId);
            if (!state.stop || state.turn !== turn || !isActive(run.status)) return run.status;
            const stopped = await cancelArtifactAppAgentRun(runId).catch(() => null);
            // Not yet: asked again on the next tick.
            if (!stopped) return run.status;
            if (state.turn === turn) state.stop = false;
            return stopped.status;
          } catch (err) {
            // Its start was refused, so its row is gone: finalize says so.
            if (isGone(err)) return 'gone';
            throw err;
          }
        },
        // A stop still to be done goes on when the app closes or the tab is hidden.
        watching: () =>
          isFollowing(state, turn) || (cancelled && state.stop && state.turn === turn),
        hidden: () => !state.stop && isHidden(),
      });
      if (state.polling === turn) state.polling = null;
      // The key may have moved on during the last read.
      if (isFollowing(state, turn)) void finalize(key, outcome === 'gave-up');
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
      const lose = (error: string, need: KeyState['need']): void => {
        state.run = { ...state.run, status: 'failed', output: '', error };
        setNeed(state, need);
      };
      const lost = (): void =>
        lose('Lost track of this run. Try again, or reopen the app to check on it.', {
          kind: 'unavailable',
          go: () => finalize(key),
        });
      try {
        const { run } = await getArtifactAppAgentRun(runId);
        if (!isCurrent(state, turn)) return;
        if (!isActive(run.status)) {
          if (!(await adopt(key, run, turn))) return;
        } else if (gaveUp) {
          lost();
        } else {
          // That end was an earlier run's: this one goes on.
          state.run = { ...state.run, status: 'running', error: null };
          watch(key);
        }
      } catch (err) {
        if (!isCurrent(state, turn)) return;
        if (err instanceof RunMismatchError) lose(err.message, null);
        else if (isGone(err)) lose('This run did not start. Try again.', null);
        else lost();
      }
      postState(key);
    }

    /**
     * Take the key's newest run, and follow it if it is still going. False when there is none (no
     * active one, with `active`), or the key moved on since `turn`.
     */
    async function takeLatest(key: string, turn: number, active = false): Promise<boolean> {
      const latest = (await listArtifactAppAgentRuns(ref, key)).runs[0];
      if (!latest || (active && !isActive(latest.status))) return false;
      if (!isCurrent(stateFor(key), turn) || !(await adopt(key, latest, turn))) return false;
      if (isActive(latest.status)) watch(key);
      return true;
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
        if (atRest()) await takeLatest(key, turn);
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
      if (isActive(state.run.status)) {
        // One run per key: the app gets back the one it has.
        postState(key);
        return;
      }
      const turn = (state.turn += 1);
      state.run = { ...IDLE_RUN, status: 'starting' };
      state.stop = false;
      // A card that waits to send stays while this is tried, now for this prompt: an approval may
      // be under way on it.
      const send = { kind: 'send', go: () => startRun(key, prompt, agentSlug) } as const;
      setNeed(state, state.need?.kind === 'send' ? send : null);
      const before = round;

      try {
        const { run } = await startArtifactAppAgentRun({
          ...ref,
          prompt,
          key,
          ...(agentSlug ? { agentSlug } : {}),
        });
        state.conversationId = run.conversationId;
        state.agentSlug = run.agentSlug;
        state.run = { ...IDLE_RUN, runId: run.id, status: 'running' };
        if (cancelled) {
          if (state.stop) await cancelRun(key);
          return;
        }
        setNeed(state, null);
        postEvent(key, { kind: 'accepted', runId: run.id });
        watch(key);
        if (state.stop) await cancelRun(key);
      } catch (err) {
        // The key is busy with a run this app doesn't show (another tab's): show that one.
        const taken =
          (err as { status?: number } | null)?.status === 409 &&
          (await takeLatest(key, turn, true).catch(() => false));
        if (cancelled) return;
        if (taken) {
          postState(key);
          if (state.stop) await cancelRun(key);
          return;
        }
        if (state.stop) {
          state.run = { ...IDLE_RUN, status: 'cancelled' };
          setNeed(state, null);
          postState(key);
          return;
        }
        const refused = needsApproval(err);
        if (refused && round !== before) {
          // Approved while this was on its way.
          state.run = IDLE_RUN;
          return startRun(key, prompt, agentSlug);
        }
        const error = refused ? needText('send') : describeError(err);
        state.run = { ...IDLE_RUN, status: 'failed', error };
        // Any other failure may have come after the run was accepted: its prompt isn't sent again.
        setNeed(state, refused ? send : null);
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
      state.stop = true;
      const stopped = await cancelArtifactAppAgentRun(runId).catch(() => null);
      if (state.turn !== turn) return;
      if (!stopped) {
        // Another tab's run that is still starting, or a failure: the poll asks again until it is
        // stopped or over.
        void pollUntilSettled(key, turn);
        return;
      }
      state.stop = false;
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

const isHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/** The run's row is no longer there for this viewer. */
function isGone(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  return status === 403 || status === 404;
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
  // `fetch` rejects with one when there is no answer at all.
  if (err instanceof TypeError) {
    return "Couldn't reach Claw. Check your connection and try again.";
  }
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) {
    return err instanceof Error ? err.message : 'You do not have access to run this agent.';
  }
  if (status === 429) return 'Too many agent runs recently. Try again in a little while.';
  return err instanceof Error ? err.message : 'Could not start the agent.';
}
