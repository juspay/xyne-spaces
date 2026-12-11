/**
 * Start, stream, cancel and interrupt runs from inside claw-auth.
 *
 * claw-auth used to drive its own runs over HTTP (`POST /internal/run` and
 * friends), minting a run token to prove who the run was for. These are the
 * same operations as plain calls: the caller already knows the user, so it
 * passes the id, and nothing has to prove it.
 */
import { ClawSseParser } from "xyne-claw-shared";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { fetchClawRunWithRetry } from "./claw-fetch.js";
import { consumeAlreadyOpenStream, type ConsumeClawStreamOptions, type ConsumeClawStreamResult } from "./consume-claw-stream.js";
import { cancelDataPlaneRun, copyRefs } from "./data-plane.js";
import { AGENT_RUN_USER } from "./agent-owned-run.js";
import { publishLiveEvent } from "./live-conversation-bus.js";
import { armHeadlessFinalizeCheck, isScheduledOrAutomationEvent, postBrokenSseTerminalCallback } from "./run-bridge.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import type { VerifiedActor } from "./run-actor.js";
import { persistRunStart, prepareRun, startRun, type StartRunInput, type StartRunResult } from "./start-run.js";
import type { BrowserRun } from "./transit.js";

const log = createLogger("run-control");

export interface RunFor {
  /** The user the run acts for. Omit for a run that names no user. */
  userId?: string | undefined;
  signal?: AbortSignal | undefined;
  /** The user's own Spaces credentials, when the turn came from their browser (spaces-request-auth.ts). */
  resolveSpacesAuth?: StartRunInput["resolveSpacesAuth"];
  /** The browser's transit key and device signature, when the turn came from a chat route (transit.ts). */
  browser?: BrowserRun | undefined;
  /**
   * Who is starting this run, for callers that have proved it.
   *
   * Typed here so a plain object cannot be passed without a cast; the run layer
   * still verifies it at runtime and falls to least privilege if it is not one
   * it sealed. Typed at the API boundary, checked at the trust boundary.
   */
  actor?: VerifiedActor | undefined;
}

function inputFor(body: Record<string, unknown>, { userId, resolveSpacesAuth, browser, actor }: RunFor, wantsSse: boolean): StartRunInput {
  const user = userId?.trim() || undefined;
  return {
    // Through JSON, as the body used to travel: undefined fields are dropped.
    body: JSON.parse(JSON.stringify({ ...body, ...(user ? { userId: user } : {}) })) as Record<string, unknown>,
    isInternalRun: true,
    wantsSse,
    authenticatedUserId: user,
    ...(actor ? { actor } : {}),
    ...(resolveSpacesAuth ? { resolveSpacesAuth } : {}),
    ...(browser ? { browser } : {}),
  };
}

/** Start a run and return once it is dispatched (or queued). */
export async function runFor(body: Record<string, unknown>, who: RunFor = {}): Promise<StartRunResult> {
  return startRun(inputFor(body, who, false));
}

export type RunStream =
  | { ok: true; sessionId: string; stream: ReadableStream<Uint8Array> }
  | { ok: false; status: number; error: string };

/**
 * Start a run and return the runtime's event stream. The run is recorded once
 * the runtime accepts it. If the stream ends without a `done` frame (the reader
 * cancelled, or the connection broke), the run is either left to finish through
 * its callback or failed, as the HTTP route used to do.
 */
export async function openRunStream(body: Record<string, unknown>, who: RunFor = {}): Promise<RunStream> {
  const preparation = await prepareRun(inputFor(body, who, true));
  if (!preparation.ok) return { ok: false, status: preparation.status, error: preparation.error };
  const prepared = preparation.prepared;
  const { sessionId, sessionToken, forwardBody, conversationId, agentSlug, eventType, callbackUrl } = prepared;

  let clawRes: globalThis.Response;
  try {
    clawRes = await fetchClawRunWithRetry(
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(forwardBody),
        ...(who.signal ? { signal: who.signal } : {}),
      },
      "sse-pass-through",
    );
  } catch (err) {
    log.error(`[run-control] claw unreachable (sessionId=${sessionId}): ${errMsg(err)}`);
    return { ok: false, status: 502, error: "Failed to reach agent service" };
  }
  if (!clawRes.ok || !clawRes.body) {
    const errText = await clawRes.text().catch(() => "");
    log.error(`[run-control] claw SSE returned ${clawRes.status}: ${errText.slice(0, 300)}`);
    return { ok: false, status: clawRes.status || 502, error: errText || "Failed to reach agent service" };
  }

  await persistRunStart(prepared);

  const upstream = (clawRes.body as ReadableStream<Uint8Array>).getReader();
  const parser = new ClawSseParser();
  const decoder = new TextDecoder("utf-8");
  let sawDone = false;
  let finished = false;

  const finish = async (broken: boolean): Promise<void> => {
    if (finished) return;
    finished = true;
    try {
      upstream.releaseLock();
    } catch {
      /* already released */
    }
    if (sawDone) return;
    const common = {
      sessionId,
      sessionToken,
      conversationId: typeof conversationId === "string" ? conversationId : undefined,
      agentSlug: typeof agentSlug === "string" ? agentSlug : undefined,
      eventType,
      fastMode: prepared.effectiveFastMode,
    };
    if (callbackUrl && !isScheduledOrAutomationEvent(eventType)) {
      // The runtime keeps running after the reader goes away and finalizes via
      // its callback; failing the run here would race that.
      log.warn(`[run-control] stream lost; run continues headless (session=${sessionId})`);
      armHeadlessFinalizeCheck({ ...common, callbackUrl });
    } else {
      await postBrokenSseTerminalCallback({
        ...common,
        callbackUrl,
        logPrefix: broken ? "pass-through pipe error" : "pass-through ended before done",
      });
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await upstream.read();
        if (done) {
          await finish(false);
          controller.close();
          return;
        }
        for (const event of parser.feed(decoder.decode(value, { stream: true }))) {
          if (event.event === "done") sawDone = true;
        }
        controller.enqueue(value);
      } catch (err) {
        log.error(`[run-control] stream error (sessionId=${sessionId}): ${errMsg(err)}`);
        // Tell the reader why the stream ended (consumeClawStream's onError).
        controller.enqueue(
          new TextEncoder().encode(`event: error\ndata: ${JSON.stringify({ error: errMsg(err) || "pipe error" })}\n\n`),
        );
        await finish(true);
        controller.close();
      }
    },
    async cancel() {
      log.info(`[run-control] reader cancelled, cancelling claw upstream (sessionId=${sessionId})`);
      await upstream.cancel().catch(() => undefined);
      await finish(false);
    },
  });

  return { ok: true, sessionId, stream };
}

/** Start a run and read its stream to the end with `opts.handlers`; throws if the start is refused. */
export async function consumeRunStream(
  body: Record<string, unknown>,
  who: RunFor,
  opts: Omit<ConsumeClawStreamOptions, "url" | "body" | "extraHeaders">,
): Promise<ConsumeClawStreamResult> {
  const opened = await openRunStream(body, { ...who, ...(opts.signal ? { signal: opts.signal } : {}) });
  if (!opened.ok) throw new Error(`Claw SSE upstream returned ${opened.status}: ${opened.error.slice(0, 500)}`);
  return consumeAlreadyOpenStream(opened.stream, opts.handlers, opts.onSeqGap, opts.artifactContext);
}

export interface RunControlResult {
  status: number;
  body: Record<string, unknown>;
}

async function controlRun(action: "cancel" | "interrupt-with-reply", sessionId: string, userId: string): Promise<RunControlResult> {
  if (!sessionId) return { status: 400, body: { success: false, error: "sessionId is required" } };
  if (!userId.trim()) return { status: 400, body: { success: false, error: "the run's user is required" } };
  const url = `${CONFIG.xyneClawUrl}/run/${encodeURIComponent(sessionId)}/${action}`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-claw", "POST", url),
        "x-user-id": userId.trim(),
      },
    });
    const body = (await clawRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!clawRes.ok) {
      return { status: clawRes.status, body: body ?? { success: false, error: `${action} failed: HTTP ${clawRes.status}` } };
    }
    return { status: 200, body: body ?? { success: true, sessionId } };
  } catch (err) {
    log.error(`[run-control] ${action} to xyne-claw failed: ${errMsg(err)}`);
    return { status: 502, body: { success: false, error: "Failed to reach agent service" } };
  }
}

/**
 * Cancel a run, if the caller owns it.
 *
 * `userIds` is every identity the caller may act as (its own id plus aliases);
 * it defaults to `userId`, which is what internal callers pass after reading the
 * run row themselves.
 *
 * Two bugs this shape exists to close, both arriving with #3536 :
 *
 * ONE — anyone could cancel anyone. The stop was sent to the runtime FIRST,
 * unconditionally, and ownership gated only the data-plane stop. So any
 * authenticated caller could halt another user's run at the runtime and merely
 * fail to stop its data plane. Ownership is now decided BEFORE the runtime is
 * told anything, against the run ROW rather than the caller's claim.
 *
 * TWO — a run with no user could not be cancelled at all. `controlRun` refuses a
 * blank user with a 400, and the owner lookup could not match one either, so
 * `cancelRun(sessionId, run.userId ?? "")` stopped nothing and said so in a way
 * its callers discard. A run with no user has no owner to protect, so it stays
 * cancellable and acts as the agent user.
 *
 * Missing and not-yours both answer 404, deliberately: telling them apart is a
 * probe for which session ids exist. A row that was never written is therefore
 * not cancellable — the trade is intentional, and the canonical run-start path
 * now awaits that row for every chat surface rather than writing it
 * fire-and-forget.
 */
export async function cancelRun(sessionId: string, userId: string, userIds: string[] = [userId]): Promise<RunControlResult> {
  if (!sessionId) return { status: 400, body: { success: false, error: "sessionId is required" } };

  // try/catch rather than `.catch()`: this must not depend on the repository
  // returning a thenable, so a lookup failure is a refusal and never a throw.
  let run: { sessionId: string; userId: string | null; conversationId: string | null } | null = null;
  try {
    run = await prisma.agentRun.findFirst({ where: { sessionId }, select: { sessionId: true, userId: true, conversationId: true } });
  } catch (err) {
    log.warn(`[run-control] cancel: run lookup failed for ${sessionId}: ${errMsg(err)}`);
    run = null;
  }
  const notFound: RunControlResult = { status: 404, body: { success: false, error: "Run not found" } };
  if (!run) {
    log.warn(`[run-control] cancel refused: no run row for ${sessionId}`);
    return notFound;
  }

  const rowUser = run.userId?.trim() ?? "";
  // Bug TWO: nothing to protect, so nothing to refuse.
  const ownerless = !rowUser || rowUser === AGENT_RUN_USER;
  const claimed = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))];
  const owned = ownerless || claimed.includes(rowUser);
  if (!owned) {
    log.warn(`[run-control] cancel refused: ${sessionId} belongs to another user`);
    return notFound;
  }

  // Bug ONE: only now does the runtime hear about it.
  const result = await controlRun("cancel", sessionId, rowUser || AGENT_RUN_USER);
  // Ownership is proven, so the data plane always stops — this used to be the
  // only owner-gated half, which is what made the runtime stop unauthenticated.
  await cancelDataPlaneRun(sessionId);
  // Tell live readers NOW. The legacy driving stream sent a `cancelled` event
  // from its held connection; a T-08 reader has no held connection, so the bus
  // carries it — the spec folds cancellation into `done` with its status, and a
  // late runtime callback (if one still lands) republishes the same terminal
  // state rather than contradicting it.
  if (run.conversationId) {
    publishLiveEvent(run.conversationId, {
      type: "done",
      conversationId: run.conversationId,
      userId: rowUser || AGENT_RUN_USER,
      status: "cancelled",
      ts: Date.now(),
    });
  }
  return result;
}

/** Ask `userId`'s active run to post a partial reply, then take the queued follow-up. */
export function interruptRun(sessionId: string, userId: string): Promise<RunControlResult> {
  return controlRun("interrupt-with-reply", sessionId, userId);
}

/** Forget a conversation's runtime session (the `/clear` command). */
export async function clearSession(body: Record<string, unknown>): Promise<RunControlResult> {
  const url = `${CONFIG.xyneClawUrl}/clear-session`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-claw", "POST", url) },
      body: JSON.stringify(body),
    });
    const resBody = (await clawRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!clawRes.ok) {
      return { status: clawRes.status, body: resBody ?? { success: false, error: `clear-session failed: HTTP ${clawRes.status}` } };
    }
    return { status: 200, body: resBody ?? { success: true } };
  } catch (err) {
    log.error(`[run-control] clear-session to xyne-claw failed: ${errMsg(err)}`);
    return { status: 502, body: { success: false, error: "Failed to reach agent service" } };
  }
}

/** xyne-claw's reply; `refs`: the data-plane references the cloned history points at. */
const CloneReply = z
  .object({ success: z.boolean(), error: z.string(), targetExisted: z.boolean(), refs: z.array(z.string()) })
  .partial()
  .catch({});

export interface CloneSessionArgs {
  sourceConversationId: string;
  targetConversationId: string;
  branchMode: "lastUser" | "beforeLastUser" | "full";
  /** Re-seals a sealed session for the target's owner (encryption-scope-token.ts); required to copy one across conversations. */
  encryptionTransferToken?: string | undefined;
}

/**
 * Copy a conversation's runtime session to another conversation (chat
 * branching). claw-auth doesn't own the session files, so xyne-claw makes the
 * copy; the data-plane references its history points at are then copied for the
 * target, or the copy is dropped.
 */
export async function cloneSession(args: CloneSessionArgs): Promise<{ success: boolean; error?: string; targetExisted?: boolean }> {
  const { sourceConversationId, targetConversationId, branchMode, encryptionTransferToken } = args;
  const url = `${CONFIG.xyneClawUrl}/clone-session`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-claw", "POST", url) },
      body: JSON.stringify({
        sourceConversationId,
        targetConversationId,
        branchMode,
        ...(encryptionTransferToken ? { encryptionTransferToken } : {}),
      }),
    });
    const body = CloneReply.parse(await clawRes.json().catch(() => ({})));
    if (!clawRes.ok) return { success: false, error: body.error ?? `clone-session HTTP ${clawRes.status}` };
    const refs = body.refs ?? [];
    if (body.success === true && body.refs && encryptionTransferToken) {
      try {
        const copied = await copyRefs(encryptionTransferToken, refs);
        if (copied.missing > 0) log.warn(`[run-control] clone-session ${targetConversationId}: ${copied.missing} of ${refs.length} references not found for the source`);
        if (copied.failed > 0) throw new Error(`${copied.failed} of ${refs.length} references could not be re-sealed`);
      } catch (err) {
        log.error(`[run-control] clone-session ${targetConversationId}: copying references failed: ${errMsg(err)}`);
        // Drop the clone: its history would point at references the target can't open, and
        // every model call there would fail. The caller falls back to starting fresh.
        const clearUrl = `${CONFIG.xyneClawUrl}/clear-session`;
        await internalFetch(clearUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-claw", "POST", clearUrl) },
          body: JSON.stringify({ conversationId: targetConversationId }),
        })
          .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); })
          .catch((e: unknown) => log.error(`[run-control] clone-session ${targetConversationId}: could not drop the clone: ${errMsg(e)}`));
        return { success: false, error: "The history was cloned but its references could not be copied; the clone was dropped" };
      }
    }
    if (body.success !== true) return { success: false, error: body.error ?? "clone-session failed" };
    return { success: true, ...(body.targetExisted ? { targetExisted: true } : {}) };
  } catch (err) {
    log.error(`[run-control] clone-session forward failed: ${errMsg(err)}`);
    return { success: false, error: "Failed to reach agent service" };
  }
}
