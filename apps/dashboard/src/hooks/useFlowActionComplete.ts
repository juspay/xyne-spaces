import { useCallback, useEffect, useRef } from 'react';
import type { FlowDefinition } from '@xyne/shared';
import { xyneAIStreamManager } from '../services/XyneAI';
import { fetchV2ConversationMessages } from '../services/XyneAI/XyneAISessionsV2Service';
import { flowMessageId, type Message } from '../components/Chat/XyneAISidebar/utils/XyneAITypes';

export interface FlowActionCompleteOptions {
  conversationId: string | undefined;
  agentSlug: string | null | undefined;
  /** Manager thread key this surface's streams are registered under. */
  threadId: string;
  enabled: boolean;
  messages: Message[];
  setMessages: (next: Message[]) => void;
  detachLiveViewer: () => void;
  /** Ref shape differs per surface, so storing the detach fn is the caller's. */
  storeLiveViewer: (detach: () => void) => void;
}

/**
 * The continuation runs on the server and can land long after the click: it waits out
 * the conversation lock before it even dispatches (xyne-ai-continuation, up to 120s).
 * A single read at submit time therefore finds the thread exactly as it was, and the
 * turn — the reply, or the card offering to resume it — never appears until a reload.
 */
const CONTINUATION_POLL_MS = 3_000;
const CONTINUATION_POLL_DEADLINE_MS = 135_000;
/** Rounds to keep looking after the turn settles, for a card written as the run closes. */
const CONTINUATION_SETTLE_ROUNDS = 2;

/**
 * The row a message's cards belong to. Mid-run a streamed message's `id` is a client-side
 * placeholder — AIChatThread renders cards with `flowMessageId(flow, message.id)` for the same
 * reason — so matching the server's rows on `message.id` alone silently matches nothing.
 */
function cardRowId(message: Message): string {
  const flow = message.uiFlows?.[0];
  return flow ? flowMessageId(flow, message.id) : message.id;
}

/**
 * The server's cards merged onto the surface's own list. `changed` is keyed by the LOCAL id,
 * because that is what the stream manager holds; the flows come from the server's row.
 */
export function reconcileServerFlows(
  base: Message[],
  fresh: Message[],
): {
  merged: Message[];
  changed: Array<{ id: string; uiFlows: FlowDefinition[] }>;
  appended: Message[];
} {
  // the server's cards, keyed by the row they are stored on
  const flowsByRow = new Map(fresh.map(m => [m.id, m.uiFlows]));
  const changed: Array<{ id: string; uiFlows: FlowDefinition[] }> = [];
  const merged = base.map(msg => {
    // look the message up by the row ITS CARD names, not by the message's own id
    const serverFlows = flowsByRow.get(cardRowId(msg));
    if (!serverFlows?.length) return msg;
    // same card as we already show: nothing to write, and no re-render
    if (JSON.stringify(serverFlows) === JSON.stringify(msg.uiFlows)) return msg;
    // changed: record it under the LOCAL id, which is what the stream manager holds
    changed.push({ id: msg.id, uiFlows: serverFlows });
    return { ...msg, uiFlows: serverFlows };
  });
  // Pick up turns this surface lacks — the continuation's reply once it lands. Both ids,
  // so a row this surface already shows under a placeholder is not appended a second time.
  const known = new Set(base.flatMap(m => [m.id, cardRowId(m)]));
  const appended = fresh
    .filter(m => !known.has(m.id))
    .map(m => ({
      ...m,
      isStreaming: false,
      timestamp: m.timestamp instanceof Date ? m.timestamp : new Date(m.timestamp),
    }));
  return { merged: appended.length > 0 ? [...merged, ...appended] : merged, changed, appended };
}

/** A round's findings, and the writes it would make — applied only while still current. */
export interface ContinuationPollStep {
  round: ContinuationPollRound;
  apply: () => void;
}

/**
 * Drive the poll. Reading is separated from writing so a round that was superseded WHILE ITS
 * FETCH WAS IN FLIGHT is dropped instead of landing on state that has moved on — a newer card
 * action, or a different conversation.
 */
export async function pollContinuation(deps: {
  read: (attach: boolean) => Promise<ContinuationPollStep>;
  isCurrent: () => boolean;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  deadlineAt: number;
}): Promise<void> {
  // first read, straight after the click: picks up the flipped card and re-attaches the viewer
  const first = await deps.read(true);
  // the user moved on while that was in flight — drop it rather than write stale state
  if (!deps.isCurrent()) return;
  first.apply();
  // this round's card change is the ECHO of the card just actioned (flow-action persists it
  // before responding), so it is NOT the card this loop waits for — never a reason to stop
  let quiet = 0;
  let stop = false;
  while (!stop && deps.now() < deps.deadlineAt) {
    await deps.wait(CONTINUATION_POLL_MS);
    // cancelled while sleeping
    if (!deps.isCurrent()) return;
    const step = await deps.read(false);
    // cancelled while fetching: the write below would land on a thread that has moved on
    if (!deps.isCurrent()) return;
    step.apply();
    // the card landed, or the turn settled quietly -> stop; still being written -> keep going
    ({ quiet, stop } = continuationPollNext(step.round, quiet));
  }
}

/** What one poll found. */
export interface ContinuationPollRound {
  /** Turns this surface had never seen. */
  arrived: number;
  /** Turns whose cards changed — the draft card the run posts as it closes. */
  cards: number;
  /** A turn the server has opened but not filled: its answer is still being written. */
  writing: boolean;
}

/**
 * Whether to keep polling, and how many quiet rounds have passed. A turn's row appears when
 * the run is DISPATCHED and its card is written when the run ENDS, a minute or more later —
 * so a new turn is the signal to keep looking, not to stop.
 */
export function continuationPollNext(
  round: ContinuationPollRound,
  quiet: number,
): { quiet: number; stop: boolean } {
  if (round.cards > 0) return { quiet, stop: true }; // the card landed — nothing left to wait for
  if (round.writing || round.arrived > 0) return { quiet: 0, stop: false }; // still in flight
  const next = quiet + 1;
  return { quiet: next, stop: next >= CONTINUATION_SETTLE_ROUNDS };
}

/**
 * Shared by the /ai chat and the Xyne AI sidebar: re-read a message's FlowUI
 * cards after one completes an action. The server has already flipped the
 * stored card and dispatched any continuation, so re-reading beats synthesising
 * — a card left on its pending version stays submittable.
 */
export function useFlowActionComplete(options: FlowActionCompleteOptions): () => void {
  const {
    conversationId,
    agentSlug,
    threadId,
    enabled,
    messages,
    setMessages,
    detachLiveViewer,
    storeLiveViewer,
  } = options;

  // Ref, not a dep: this goes into a React.memo'd row, so a new function per
  // stream chunk would re-render every message for every token.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // Bumped on every click, on unmount, and whenever the surface moves to another
  // conversation — a poll started for chat A runs for up to two minutes and would otherwise
  // still be writing A's messages into B. Bumping retires it at its next check.
  const pollGeneration = useRef(0);
  useEffect(
    () => (): void => {
      pollGeneration.current += 1;
    },
    [conversationId, threadId],
  );

  return useCallback((): void => {
    if (!conversationId || !enabled) return;
    pollGeneration.current += 1;
    const generation = pollGeneration.current;

    /**
     * Read the server's copy and work out what this surface would change — WITHOUT writing.
     * `attach` is for the first pass only: re-attaching the live viewer on every poll
     * would defeat its dedupe and seed a "Thinking…" placeholder per round.
     */
    const read = async (attach: boolean): Promise<ContinuationPollStep> => {
      // what the server holds for this conversation right now (a failure reads as "no news")
      const fresh = await fetchV2ConversationMessages(conversationId, agentSlug).catch(() => null);
      // what this surface is showing: a live stream owns the list while one is attached
      const base = xyneAIStreamManager.getActiveStream(threadId)?.messages ?? messagesRef.current;
      // work out the difference without touching anything yet
      const reconciled = fresh ? reconcileServerFlows(base, fresh) : null;
      const merged = reconciled?.merged ?? base;
      const changedFlows = reconciled?.changed ?? [];
      const arrived = reconciled?.appended.length ?? 0;
      // A turn the server has opened but not finished: the row is created when the run is
      // dispatched and filled when it ends, so an empty one means the answer is still coming.
      const writing = (fresh ?? []).some(
        m =>
          m.type === 'bot' && !String(m.content ?? '').trim() && !m.errorInfo && !m.uiFlows?.length,
      );
      const round = { arrived, cards: changedFlows.length, writing };
      return {
        round,
        apply: (): void => {
          if (changedFlows.length > 0 || arrived > 0) {
            // paint it
            setMessages(merged);
            // and write it into the stream manager's copy too: component state alone is
            // forgotten on switch-back, which is how an approved card reappeared as pending
            for (const entry of changedFlows) {
              xyneAIStreamManager.patchMessageUiFlows(entry.id, entry.uiFlows);
            }
          }
          // later rounds only re-attach the viewer when a new turn actually arrived
          if (!attach && arrived === 0) return;
          // attachLiveViewer owns the dedupe; detaching first defeats it and seeds a
          // second placeholder, i.e. an extra "Thinking…" block per click.
          const live = xyneAIStreamManager.getActiveStream(threadId);
          if (live?.status === 'streaming') return;
          detachLiveViewer();
          storeLiveViewer(
            xyneAIStreamManager.attachLiveViewer(
              threadId,
              conversationId,
              agentSlug || 'ask-ai',
              merged,
            ),
          );
        },
      };
    };

    // The run's own stream carries the text, but NOT a card written as it closes — that
    // lands on the row alone, so keep reading the row until it settles.
    void pollContinuation({
      read,
      isCurrent: () => pollGeneration.current === generation,
      wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
      now: () => Date.now(),
      deadlineAt: Date.now() + CONTINUATION_POLL_DEADLINE_MS,
    });
  }, [
    conversationId,
    agentSlug,
    threadId,
    enabled,
    setMessages,
    detachLiveViewer,
    storeLiveViewer,
  ]);
}
