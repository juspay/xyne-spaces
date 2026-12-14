// Consume an SSE stream from claw and dispatch each event to a per-caller
// handler. This is the single point of contact for the new claw → claw-auth
// transport — used today by run-stream.ts, and shaped so the webhook and
// agent-chat flows can migrate by supplying the same dispatch logic they run
// in their current `/progress` handlers.
//
// Contract guarantees:
//   - Frames arrive in seq order (TCP), and we surface the seq so callers can
//     hard-fail on a gap if they want strict no-loss semantics.
//   - The consumer never blocks the agent loop: each handler is fire-and-forget
//     from the parser's perspective. If a handler throws, we log and continue
//     so a single bad event doesn't kill the whole stream.
//   - On close (normal `done`, network error, or AbortSignal), we resolve with
//     the final `done` payload if we got one, else reject so the caller can
//     decide whether to mark the run failed.
//
// Auth: a per-request service assertion for the target (lib/internal-service-auth.ts). No handshake.

import { Agent } from "undici";
import { errMsg } from "./errors.js";
import { finishAnswer, revealProgress, sanitizeAnswer } from "./reveal-answer.js";
import { ClawSseParser, type ClawStreamEvent, type ClawDoneStatus, type Todo, type UiWidget } from "xyne-claw-shared";
import { ingestArtifactSignals, ingestSandboxPreviewSignals } from "./conversation-artifact-signals.js";
import { internalServiceHeaders } from "./internal-service-auth.js";
import { internalFetch } from "./safe-fetch.js";

// An SSE run goes silent between frames while the model composes; undici's
// default 300s bodyTimeout severs the socket mid-stream ("terminated"). Every
// claw-auth → claw streaming fetch must use this dispatcher. connectTimeout
// stays so a dead engine still fails fast.
export const streamDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 10_000 });

export interface ClawStreamHandlers {
  onStarted?: (sessionId: string) => void | Promise<void>;
  onInvocation?: (sessionId: string, toolInvocation: unknown) => void | Promise<void>;
  /** `partId` names the thinking/text block the delta belongs to (absent from older pods). */
  onReasoning?: (sessionId: string, delta: string, partId?: string) => void | Promise<void>;
  onTextDelta?: (sessionId: string, delta: string, partId?: string) => void | Promise<void>;
  onAttachment?: (sessionId: string, attachment: Extract<ClawStreamEvent, { event: "attachment" }>["attachment"]) => void | Promise<void>;
  onSandboxPreview?: (sessionId: string, payload: Extract<ClawStreamEvent, { event: "sandbox-preview" }>["payload"]) => void | Promise<void>;
  onPlan?: (sessionId: string, todos: Todo[]) => void | Promise<void>;
  onPr?: (sessionId: string, pr: Extract<ClawStreamEvent, { event: "pr" }>["pr"]) => void | Promise<void>;
  onUiWidget?: (sessionId: string, widget: UiWidget) => void | Promise<void>;
  onProgressLabel?: (sessionId: string, payload: Extract<ClawStreamEvent, { event: "progress-label" }>["payload"]) => void | Promise<void>;
  onDebug?: (sessionId: string, debugEvent: unknown) => void | Promise<void>;
  onCancelled?: (sessionId: string, reason: string | undefined) => void | Promise<void>;
  /** A terminal `error` frame. The /internal/run proxy injects one of these
   *  (carrying the real ECONNRESET / body-timeout / pod-death reason) when the
   *  upstream claw stream breaks, then still closes the response cleanly — so
   *  without an explicit handler the failure reason is silently discarded and
   *  the stream just looks like it "ended without a done frame". */
  onError?: (sessionId: string | undefined, error: string) => void | Promise<void>;
  /** Called for every frame regardless of type — useful for seq tracking /
   *  drop detection / observability sinks that want everything. */
  onAny?: (event: ClawStreamEvent) => void;
}

export interface StreamArtifactContext {
  conversationId: string;
  userId: string;
  orgId?: string | null;
  messageId?: string | null;
  runId?: string | null;
}

export interface ConsumeClawStreamOptions {
  url: string;
  body: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
  handlers: ClawStreamHandlers;
  signal?: AbortSignal;
  /** Emitted when the consumer detects a sequence gap (received seq is not
   *  the expected next value). Default: log and continue. Override to fail
   *  the run hard if your caller needs strict ordering. */
  onSeqGap?: (expected: number, got: number) => void;
  artifactContext?: StreamArtifactContext;
}

export interface ConsumeClawStreamResult {
  /** The `done` payload from claw. Undefined if the stream closed without
   *  emitting `done` (network error, abort, or claw crashed). */
  result: ClawDoneStatus | undefined;
  /** Total events received, including non-data frames. */
  eventCount: number;
  /** Highest seq observed. -1 if no frames arrived. */
  lastSeq: number;
  /** The reason from a terminal `error` frame, if one arrived before EOF (the
   *  real transport/lifecycle failure the /internal/run proxy injects). This is
   *  what lets a missing-`done` close be reported with its actual cause instead
   *  of the generic "ended without a done frame". Undefined if no error frame. */
  errorReason: string | undefined;
  /** The `event` name of the last frame parsed before EOF. Lets a caller tell
   *  "ended right after started" from "ended after an error frame" from "ended
   *  mid-delta" without re-plumbing every event. Undefined if no frames. */
  lastEventName: string | undefined;
}

export async function consumeClawStream(opts: ConsumeClawStreamOptions): Promise<ConsumeClawStreamResult> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...(opts.extraHeaders ?? {}),
    ...internalServiceHeaders("POST", opts.url),
  };

  const fetchInit = {
    method: "POST",
    headers,
    body: JSON.stringify(opts.body),
    // `dispatcher` is an undici extension not in the DOM RequestInit type.
    dispatcher: streamDispatcher,
    ...(opts.signal ? { signal: opts.signal } : {}),
  } as unknown as RequestInit;

  const response = await internalFetch(opts.url, fetchInit, { stream: true });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Claw SSE upstream returned ${response.status}: ${text.slice(0, 500)}`);
  }
  if (!response.body) {
    throw new Error("Claw SSE response has no body");
  }

  return consumeAlreadyOpenStream(response.body as ReadableStream<Uint8Array>, opts.handlers, opts.onSeqGap, opts.artifactContext);
}

// Consume an already-open SSE body stream. Used when the caller already has
// a Response in hand (e.g. the proxy did a probe fetch and wants to hand the
// same body to a background bridge) — saves a second roundtrip to claw.
export async function consumeAlreadyOpenStream(
  body: ReadableStream<Uint8Array>,
  handlers: ClawStreamHandlers,
  onSeqGap?: (expected: number, got: number) => void,
  artifactContext?: StreamArtifactContext,
): Promise<ConsumeClawStreamResult> {
  const parser = new ClawSseParser();
  const decoder = new TextDecoder("utf-8");
  let eventCount = 0;
  let lastSeq = -1;
  let expectedSeq = 0;
  let result: ClawDoneStatus | undefined;
  let errorReason: string | undefined;
  let lastEventName: string | undefined;
  const ingestGate = { inFlight: 0, warned: false };

  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      const events = parser.feed(text);
      for (const event of events) {
        eventCount++;
        if (typeof event.seq === "number") {
          if (event.seq !== expectedSeq && onSeqGap) {
            try { onSeqGap(expectedSeq, event.seq); } catch { /* swallow */ }
          }
          lastSeq = event.seq;
          expectedSeq = event.seq + 1;
        }
        lastEventName = event.event;
        // A tool card arrives with markers; fill it before any handler stores or forwards it.
        if (event.event === "invocation") event.toolInvocation = await revealProgress(event.sessionId, event.toolInvocation);
        // An MCP tool's file arrives sealed; open it before any handler forwards it.
        if (event.event === "attachment") event.attachment = await revealProgress(event.sessionId, event.attachment);
        try { handlers.onAny?.(event); } catch (err) { logHandlerError("onAny", err); }
        await dispatch(event, handlers);
        if (artifactContext) scheduleIngest(event, artifactContext, ingestGate);
        if (event.event === "done") {
          // The answer arrives as markers; fill it before any consumer stores or forwards it.
          result = await finishAnswer(event.sessionId, event.result).catch((err) => {
            console.error(`[consume-claw-stream] answer not revealed (session=${event.sessionId}): ${errMsg(err)}`);
            return sanitizeAnswer(event.result);
          });
        } else if (event.event === "error") {
          errorReason = event.error;
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  return { result, eventCount, lastSeq, errorReason, lastEventName };
}

async function dispatch(event: ClawStreamEvent, handlers: ClawStreamHandlers): Promise<void> {
  try {
    switch (event.event) {
      case "started":
        await handlers.onStarted?.(event.sessionId);
        return;
      case "invocation":
        await handlers.onInvocation?.(event.sessionId, event.toolInvocation);
        return;
      case "reasoning":
        await handlers.onReasoning?.(event.sessionId, event.reasoningDelta, event.partId);
        return;
      case "delta":
        await handlers.onTextDelta?.(event.sessionId, event.textDelta, event.partId);
        return;
      case "attachment":
        await handlers.onAttachment?.(event.sessionId, event.attachment);
        return;
      case "sandbox-preview":
        await handlers.onSandboxPreview?.(event.sessionId, event.payload);
        return;
      case "plan":
        await handlers.onPlan?.(event.sessionId, event.todos);
        return;
      case "pr":
        await handlers.onPr?.(event.sessionId, event.pr);
        return;
      case "ui-widget":
        await handlers.onUiWidget?.(event.sessionId, event.widget);
        return;
      case "progress-label":
        await handlers.onProgressLabel?.(event.sessionId, event.payload);
        return;
      case "debug":
        await handlers.onDebug?.(event.sessionId, event.debugEvent);
        return;
      case "cancelled":
        await handlers.onCancelled?.(event.sessionId, event.reason);
        return;
      case "error":
        await handlers.onError?.(event.sessionId, event.error);
        return;
      case "done":
        return;
    }
  } catch (err) {
    logHandlerError(event.event, err);
  }
}

const MAX_IN_FLIGHT_INGESTS = 32;

interface IngestGate {
  inFlight: number;
  warned: boolean;
}

function scheduleIngest(event: ClawStreamEvent, ctx: StreamArtifactContext, gate: IngestGate): void {
  if (event.event !== "invocation" && event.event !== "sandbox-preview") return;
  if (gate.inFlight >= MAX_IN_FLIGHT_INGESTS) {
    if (!gate.warned) {
      gate.warned = true;
      console.warn(
        `[consume-claw-stream] artifact ingestion saturated at ${MAX_IN_FLIGHT_INGESTS} in flight; dropping further frames for this stream`,
      );
    }
    return;
  }
  gate.inFlight++;
  void ingestFrame(event, ctx).finally(() => {
    gate.inFlight--;
  });
}

async function ingestFrame(event: ClawStreamEvent, ctx: StreamArtifactContext): Promise<void> {
  try {
    if (event.event === "invocation") {
      const inv = event.toolInvocation as { toolName?: unknown; result?: unknown; isError?: unknown } | null;
      if (!inv || typeof inv !== "object" || inv.isError === true) return;
      if (typeof inv.toolName !== "string") return;
      await ingestArtifactSignals({ ...ctx, toolName: inv.toolName, toolResult: inv.result });
    } else if (event.event === "sandbox-preview") {
      await ingestSandboxPreviewSignals(ctx, event.payload);
    }
  } catch (err) {
    logHandlerError(`${event.event}:artifact-ingest`, err);
  }
}

function logHandlerError(eventName: string, err: unknown): void {
  console.warn(`[consume-claw-stream] handler for "${eventName}" threw: ${errMsg(err)}`);
}
