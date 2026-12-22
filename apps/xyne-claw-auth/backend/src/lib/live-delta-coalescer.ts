// ── Live delta coalescer ─────────────────────────────────────────────────────
// Assistant text/reasoning arrive as high-frequency deltas during a run. We batch
// them per session and publish one coalesced `delta` event to the live bus every
// ~250ms so VIEWERS (reloaded tabs, Spaces) stream the answer instead of seeing it
// appear all-at-once on `done`. Nothing partial is stored (G4: a row holds only the
// final answer's markers). Keyed by sessionId (a convId can host a host-agent run
// + a digital-twin run with the same convId), and the event carries agentSlug so
// /live's scope filter keeps them separate.
//
// Shared by BOTH run entrypoints — agent-chat.ts (v3 chat) and run-stream.ts
// (Spaces AI / Ask AI v2) — so a viewer's GET /agent-chat/:slug/chat/:convId/live
// works for either driver over the same live-conversation-bus.
//
// It also folds the run into ordered parts (thinking / text / tool calls, see
// @xyne/shared assistantParts) so a tool call flushes the text streamed before it.
import { applyPartDelta, applyToolPart, type AssistantPart } from "./chat-run-record.js";
import { publishLiveEvent, type LiveDeltaChunk } from "./live-conversation-bus.js";
import { agentRunRepository } from "../repositories/index.js";

interface DeltaBuf {
  convId: string;
  slug: string;
  userId: string | undefined; // resolved once via liveUserIdForSession, then cached
  /** Single in-flight resolution promise — every pre-resolution live flush chains
   *  on THIS one promise so delta publishes stay in order (a per-flush lookup
   *  could resolve out of order and shuffle the viewer's text). */
  userIdPromise: Promise<string | undefined> | null;
  batchText: string; // accumulated since the last live flush
  batchReasoning: string;
  /** The same batch as ordered per-part chunks, for viewers that build the timeline. */
  batchChunks: LiveDeltaChunk[];
  /** The run so far as ordered parts. */
  parts: AssistantPart[];
  liveTimer: ReturnType<typeof setTimeout> | null;
  /** Self-expiry, re-armed on every delta: drops the entry on pods that saw this
   *  run's /progress but not its terminal /callback (the common multi-replica
   *  case), so orphaned coalescers can't leak. */
  idleTimer: ReturnType<typeof setTimeout> | null;
}
const deltaCoalescers = new Map<string, DeltaBuf>();
const DELTA_LIVE_MS = 250;
const DELTA_IDLE_MS = 60_000;

// Resolve a run's triggering userId (cached) so a caller that doesn't carry it
// (the legacy /progress handlers) can still scope live events to /live viewers.
const _liveSessionUserCache = new Map<string, string>();
export async function liveUserIdForSession(sessionId: string): Promise<string | undefined> {
  const hit = _liveSessionUserCache.get(sessionId);
  if (hit) return hit;
  try {
    const run = await agentRunRepository.findBySessionId(sessionId);
    if (run?.userId) {
      if (_liveSessionUserCache.size > 5000) _liveSessionUserCache.clear(); // crude bound
      _liveSessionUserCache.set(sessionId, run.userId);
      return run.userId;
    }
  } catch {
    /* best-effort */
  }
  return undefined;
}

function flushDeltaLive(sessionId: string): void {
  const buf = deltaCoalescers.get(sessionId);
  if (!buf) return;
  buf.liveTimer = null;
  if (!buf.batchText && !buf.batchReasoning && buf.batchChunks.length === 0) return;
  const textDelta = buf.batchText || undefined;
  const reasoningDelta = buf.batchReasoning || undefined;
  const chunks = buf.batchChunks;
  buf.batchText = "";
  buf.batchReasoning = "";
  buf.batchChunks = [];
  const publish = (uid: string) =>
    publishLiveEvent(buf.convId, {
      type: "delta",
      conversationId: buf.convId,
      agentSlug: buf.slug,
      userId: uid,
      ...(textDelta ? { textDelta } : {}),
      ...(reasoningDelta ? { reasoningDelta } : {}),
      ...(chunks.length > 0 ? { chunks } : {}),
      ts: Date.now(),
    });
  if (buf.userId) { publish(buf.userId); return; }
  // Chain on the ONE resolution promise so ordering is preserved: same-promise
  // .then() callbacks run in registration (batch) order.
  void (buf.userIdPromise ?? Promise.resolve(undefined)).then((uid) => { if (uid) publish(uid); }).catch(() => {});
}

function coalescerFor(sessionId: string, convId: string, slug: string, knownUserId: string | undefined): DeltaBuf {
  let buf = deltaCoalescers.get(sessionId);
  if (!buf) {
    buf = {
      convId, slug, userId: undefined, userIdPromise: null,
      batchText: "", batchReasoning: "", batchChunks: [], parts: [],
      liveTimer: null, idleTimer: null,
    };
    // Resolve the userId once. Prefer the caller's already-resolved id (the SSE
    // paths) — same value the invocation/label publishes use, so the /live
    // allow() filter treats delta events identically — else look it up.
    if (knownUserId) { buf.userId = knownUserId; buf.userIdPromise = Promise.resolve(knownUserId); }
    else {
      const created = buf;
      buf.userIdPromise = liveUserIdForSession(sessionId).then((uid) => { created.userId = uid; return uid; }).catch(() => undefined);
    }
    deltaCoalescers.set(sessionId, buf);
  }
  return buf;
}

function armTimers(sessionId: string, buf: DeltaBuf, live: boolean): void {
  if (live && !buf.liveTimer) buf.liveTimer = setTimeout(() => flushDeltaLive(sessionId), DELTA_LIVE_MS);
  if (buf.idleTimer) clearTimeout(buf.idleTimer);
  buf.idleTimer = setTimeout(() => endDeltaCoalescer(sessionId), DELTA_IDLE_MS);
}

export function pushDelta(
  sessionId: string,
  convId: string,
  slug: string,
  textDelta: string | undefined,
  reasoningDelta: string | undefined,
  knownUserId?: string,
  /** The block the delta belongs to (claw's `<llm call>:<content index>`). */
  partId?: string,
): void {
  const buf = coalescerFor(sessionId, convId, slug, knownUserId);
  const at = new Date().toISOString();
  // A transit run's deltas (lib/transit.ts) are envelopes only the user's browser opens one
  // by one: viewers get them as chunks; they never join the text or the parts.
  const sealed = (d: string | undefined) => d?.startsWith("ENC:s1|") === true;
  if (sealed(textDelta) || sealed(reasoningDelta)) {
    if (sealed(textDelta)) buf.batchChunks.push({ type: "text", delta: textDelta!, ...(partId ? { partId } : {}) });
    if (sealed(reasoningDelta)) buf.batchChunks.push({ type: "reasoning", delta: reasoningDelta!, ...(partId ? { partId } : {}) });
    armTimers(sessionId, buf, true);
    return;
  }
  if (textDelta) {
    buf.batchText += textDelta;
    buf.batchChunks.push({ type: "text", delta: textDelta, ...(partId ? { partId } : {}) });
    buf.parts = applyPartDelta(buf.parts, { type: "text", partId, delta: textDelta, at });
  }
  if (reasoningDelta) {
    buf.batchReasoning += reasoningDelta;
    buf.batchChunks.push({ type: "reasoning", delta: reasoningDelta, ...(partId ? { partId } : {}) });
    buf.parts = applyPartDelta(buf.parts, { type: "reasoning", partId, delta: reasoningDelta, at });
  }
  armTimers(sessionId, buf, true);
}

/** Record a tool call's place in the run's parts. The invocation itself is
 *  published and persisted by the caller, as before. */
export function pushToolPart(
  sessionId: string,
  convId: string,
  slug: string,
  invocation: { toolCallId?: unknown; parentToolCallId?: unknown },
  knownUserId?: string,
): void {
  const toolCallId = typeof invocation.toolCallId === "string" ? invocation.toolCallId : undefined;
  if (!toolCallId) return;
  const buf = coalescerFor(sessionId, convId, slug, knownUserId);
  const parentToolCallId = typeof invocation.parentToolCallId === "string" ? invocation.parentToolCallId : null;
  const next = applyToolPart(buf.parts, { toolCallId, parentToolCallId }, new Date().toISOString());
  if (next === buf.parts) return;
  // Text streamed before this call belongs before it on the viewer's timeline.
  if (buf.liveTimer) { clearTimeout(buf.liveTimer); flushDeltaLive(sessionId); }
  buf.parts = next;
  armTimers(sessionId, buf, false);
}

/** Stop + drop a session's coalescer (terminal callback, or idle self-expiry). */
export function endDeltaCoalescer(sessionId: string): void {
  const buf = deltaCoalescers.get(sessionId);
  if (!buf) return;
  // Viewers get the last batch before `done` rather than losing it.
  if (buf.liveTimer) { clearTimeout(buf.liveTimer); flushDeltaLive(sessionId); }
  if (buf.idleTimer) clearTimeout(buf.idleTimer);
  deltaCoalescers.delete(sessionId);
}
