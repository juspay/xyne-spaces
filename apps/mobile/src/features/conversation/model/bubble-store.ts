import {
  RESTING,
  nextAgentState,
  sameLook,
  withParked,
  withoutParked,
  type BubbleAgentState,
  type BubbleLook,
  type ParkedThread,
  type WorkingAgents,
} from './bubbles';

/** The toast an answer drops: once, for the thread whose agent just finished. Its title is read live. */
export type BubbleToast = Readonly<{
  threadId: string;
  agentIds: readonly string[];
  agentName: string | null;
}>;

export type BubbleState = Readonly<{
  /** Whose threads these are (workspace and user), so a switch never shows another's. */
  scope: string | null;
  /** Newest first, at most `BUBBLE_PARKED_MAX`. */
  parked: readonly ParkedThread[];
  agents: Readonly<Record<string, BubbleAgentState>>;
  /** Each parked thread's look, as its watch last read it from Zero; missing until it has. */
  looks: Readonly<Record<string, BubbleLook>>;
  toast: BubbleToast | null;
}>;

const EMPTY: BubbleState = { scope: null, parked: [], agents: {}, looks: {}, toast: null };

/**
 * Parked threads, in memory only: a product decision, so bubbles do not
 * survive the app being killed. A plain module store like
 * `hold-source-store.ts`, read with `useSyncExternalStore`. The thread header
 * parks, each parked thread's watch reports its live look and agents, and the
 * bubbles read.
 */
let state: BubbleState = EMPTY;
const listeners = new Set<() => void>();

function commit(next: BubbleState): void {
  if (next === state) return;
  state = next;
  listeners.forEach(listener => listener());
}

function only<T>(
  record: Readonly<Record<string, T>>,
  keep: ReadonlySet<string>,
): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([id]) => keep.has(id)));
}

/** `parked` as the stack, with the agents, looks and toast of threads no longer in it dropped. */
function withStack(base: BubbleState, parked: readonly ParkedThread[]): BubbleState {
  const ids = new Set(parked.map(entry => entry.threadId));
  return {
    ...base,
    parked,
    agents: only(base.agents, ids),
    looks: only(base.looks, ids),
    toast: base.toast && ids.has(base.toast.threadId) ? base.toast : null,
  };
}

export function subscribeBubbles(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function getBubbles(): BubbleState {
  return state;
}

/** What `scope` may see: nothing when the threads were parked by another workspace or user. */
export function bubblesFor(current: BubbleState, scope: string | null): BubbleState {
  return scope !== null && current.scope === scope ? current : EMPTY;
}

/**
 * Parks a thread in front; a new scope starts a fresh stack. Past
 * `BUBBLE_PARKED_MAX` the least recently parked thread goes.
 */
export function parkThread(scope: string, thread: ParkedThread): void {
  const base = state.scope === scope ? state : { ...EMPTY, scope };
  commit(withStack(base, withParked(base.parked, thread)));
}

/** Lets one thread go (its ×, opening it, or its thread gone), with its agent state, look and toast. */
export function unparkThread(threadId: string): void {
  if (!state.parked.some(entry => entry.threadId === threadId)) return;
  commit(withStack(state, withoutParked(state.parked, threadId)));
}

/**
 * The thread was opened from its bubble, which keeps it parked: its answer has
 * been seen, so the bubble rests again and any toast for it goes.
 */
export function markBubbleSeen(threadId: string): void {
  const agent = state.agents[threadId];
  const toastHere = state.toast?.threadId === threadId;
  if (agent?.kind !== 'answered' && !toastHere) return;
  commit({
    ...state,
    agents: agent?.kind === 'answered' ? { ...state.agents, [threadId]: RESTING } : state.agents,
    toast: toastHere ? null : state.toast,
  });
}

/** Puts every parked thread down. */
export function clearParked(): void {
  if (state.parked.length === 0) return;
  commit({ ...EMPTY, scope: state.scope });
}

/** A parked thread's look, read live: its title, faces or conversation changed. */
export function reportBubbleLook(threadId: string, look: BubbleLook): void {
  if (!state.parked.some(entry => entry.threadId === threadId)) return;
  const previous = state.looks[threadId];
  if (previous && sameLook(previous, look)) return;
  commit({ ...state, looks: { ...state.looks, [threadId]: look } });
}

/** A parked thread's agent feed changed: `null` means none is running. */
export function reportBubbleAgents(threadId: string, working: WorkingAgents | null): void {
  if (!state.parked.some(entry => entry.threadId === threadId)) return;
  const previous = state.agents[threadId] ?? RESTING;
  const { state: next, answeredNow } = nextAgentState(previous, working);
  if (next === previous) return;
  commit({
    ...state,
    agents: { ...state.agents, [threadId]: next },
    toast:
      answeredNow && next.kind === 'answered'
        ? { threadId, agentIds: next.agentIds, agentName: next.agentName }
        : state.toast,
  });
}

export function dismissBubbleToast(threadId: string): void {
  if (state.toast?.threadId !== threadId) return;
  commit({ ...state, toast: null });
}

/** Empties the store between test cases; the app itself only ever rescopes it. */
export function resetBubblesForTests(): void {
  commit(EMPTY);
}
