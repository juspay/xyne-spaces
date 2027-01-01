/**
 * Start, stream, cancel and interrupt runs from inside claw-auth.
 *
 * claw-auth used to drive its own runs over HTTP (`POST /internal/run` and
 * friends), minting a run token to prove who the run was for. These are the
 * same operations as plain calls: the caller already knows the user, so it
 * passes the id, and nothing has to prove it.
 */
import { replyForLog } from "xyne-claw-shared/log-fields";
import { buildSandboxStoreKey, ClawSseParser } from "xyne-claw-shared";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { HttpError } from "./http.js";
import { noteRunStopped } from "./brain-run-stops.js";
import { fetchClawRunWithRetry } from "./claw-fetch.js";
import { consumeAlreadyOpenStream, type ConsumeClawStreamOptions, type ConsumeClawStreamResult } from "./consume-claw-stream.js";
import { cancelDataPlaneRun } from "./data-plane.js";
import { RUN_APPROVAL_REQUIRED } from "./approval-retry.js";
import { encryptionTransferToken, signedRequestScopeToken } from "./encryption-scope-token.js";
import { armHeadlessFinalizeCheck, isScheduledOrAutomationEvent, postBrokenSseTerminalCallback } from "./run-bridge.js";
import { internalFetch } from "./safe-fetch.js";
import { SERVICE_ASSERTION_HEADER, serviceAuthHeaders, signServiceAssertion } from "./service-assertion.js";
import { ActAsRefused, asOwnerOnApproval, asPerson } from "./act-as.js";
import { AGENT_RUN_USER } from "./agent-owned-run.js";
import { claimAtCreation, ownerOf } from "../acl/policies/conversation.js";
import { currentPrincipal, isPersonInOrg } from "../acl/principal.js";
import { conversationKind } from "./conversation-kind.js";
import { failRunStart, persistRunStart, persistUserMessage, prepareRun, startRun, type StartRunInput, type StartRunResult } from "./start-run.js";
import type { BrowserRun } from "./transit.js";

const log = createLogger("run-control");

/** Clearing or copying a session: the runtime answers once the change is in the bucket. */
const SESSION_CHANGE_TIMEOUT_MS = 120_000;

export interface RunFor {
  /** The user the run acts for. Omit for a run that names no user. */
  userId?: string | undefined;
  signal?: AbortSignal | undefined;
  /** The user's own Spaces credentials, when the turn came from their browser (spaces-request-auth.ts). */
  resolveSpacesAuth?: StartRunInput["resolveSpacesAuth"];
  /** The browser's transit key and device signature, when the turn came from a chat route (transit.ts). */
  browser?: BrowserRun | undefined;
  /** A /goal loop turn after the first (StartRunInput.goalTurn). */
  goalTurn?: StartRunInput["goalTurn"];
  /** The approved run that turn continues, when the caller kept it (StartRunInput.continuesRun). */
  continuesRun?: StartRunInput["continuesRun"];
  /** The command the runtime expands (StartRunInput.taskCommand). */
  taskCommand?: string | undefined;
  /** Writes the run's marker into the caller's rows before the run is dispatched (StartRunInput.onTask). */
  onTask?: StartRunInput["onTask"];
  /** Asks the data plane for the chat's title (StartRunInput.makeTitle). */
  makeTitle?: StartRunInput["makeTitle"];
  /** The desk canvas the run generates (StartRunInput.canvasConversationId). */
  canvasConversationId?: string | undefined;
  /**
   * The run is `userId`'s, started by another person's approval of their card (lib/act-as.ts
   * asOwnerOnApproval): set only after verifying the owner's card; `browser` must carry the
   * approver's signed click.
   */
  ownerCardApproved?: boolean | undefined;
  /** Spaces' note for a run the agent owns, read for no other run (StartRunInput.spacesAgent). */
  spacesAgent?: string | undefined;
  /** Started outside any request (a worker, a socket listener): may act as `userId` with no principal (lib/act-as.ts asPerson). */
  background?: boolean | undefined;
  /** `userId`'s own message started the run (StartRunInput.startedByPerson). */
  startedByPerson?: StartRunInput["startedByPerson"];
}

function inputFor(body: Record<string, unknown>, { userId, resolveSpacesAuth, browser, goalTurn, continuesRun, taskCommand, onTask, makeTitle, canvasConversationId, spacesAgent, startedByPerson }: RunFor, wantsSse: boolean): StartRunInput {
  const user = userId?.trim() || undefined;
  return {
    // Through JSON, as the body used to travel: undefined fields are dropped.
    body: JSON.parse(JSON.stringify({ ...body, ...(user ? { userId: user } : {}) })) as Record<string, unknown>,
    isInternalRun: true,
    wantsSse,
    authenticatedUserId: user,
    ...(resolveSpacesAuth ? { resolveSpacesAuth } : {}),
    ...(browser ? { browser } : {}),
    ...(goalTurn ? { goalTurn } : {}),
    ...(continuesRun ? { continuesRun } : {}),
    ...(taskCommand ? { taskCommand } : {}),
    ...(onTask ? { onTask } : {}),
    ...(makeTitle ? { makeTitle } : {}),
    ...(canvasConversationId ? { canvasConversationId } : {}),
    ...(spacesAgent ? { spacesAgent } : {}),
    ...(startedByPerson ? { startedByPerson } : {}),
  };
}

/** Start a run and return once it is dispatched (or queued). */
export async function runFor(body: Record<string, unknown>, who: RunFor = {}): Promise<StartRunResult> {
  return asRunUser(body, who, () => startRun(inputFor(body, who, false)));
}

/**
 * A run's rows (its chat turn, its AgentRun) are its person's: a worker or service starting one
 * acts as that person (lib/act-as.ts); a request acting as someone else is refused there. A run
 * the agent owns (user "agent") starts only from that agent's own run principal (acl/identity.ts
 * runPrincipal), never a person's principal named "agent".
 */
async function asRunUser<T>(body: Record<string, unknown>, who: RunFor, fn: () => Promise<T>): Promise<T> {
  const userId = who.userId?.trim() || (typeof body["userId"] === "string" ? body["userId"].trim() : "");
  if (!userId) return fn();
  if (userId === AGENT_RUN_USER) {
    const p = currentPrincipal();
    if (p?.kind !== "run" || p.userId !== AGENT_RUN_USER || !p.agentSlug || p.agentSlug !== body["agentSlug"]) {
      throw new ActAsRefused("an agent-owned run starts only as that agent's own run");
    }
    // Its own conversation gets its owner row here: the agent's editors open the run's texts by it.
    const id = typeof body["conversationId"] === "string" ? body["conversationId"] : "";
    const kind = conversationKind(id);
    if ((kind === "automation" || kind === "agent") && !(isPersonInOrg(p) && (await claimAtCreation({ ...ownerOf(p), id, kind })))) {
      throw new ActAsRefused("the conversation is not this agent's");
    }
    return fn();
  }
  if (who.ownerCardApproved) return asOwnerOnApproval(userId, who.browser, fn);
  return asPerson(userId, undefined, fn, { background: !!who.background });
}

export type RunStream =
  | { ok: true; sessionId: string; task: string; stream: ReadableStream<Uint8Array> }
  /** `code`: the reason in short, for the log. `raw`: `error` is the runtime's own reply, for the log; else a refusal's text. */
  | { ok: false; status: number; code?: string; error: string; raw?: boolean };

/**
 * Start a run and return the runtime's event stream. The run is recorded before
 * the runtime gets it. If the stream ends without a `done` frame (the reader
 * cancelled, or the connection broke), the run is either left to finish through
 * its callback or failed, as the HTTP route used to do.
 */
export async function openRunStream(body: Record<string, unknown>, who: RunFor = {}): Promise<RunStream> {
  return asRunUser(body, who, () => openRunStreamAsUser(body, who));
}

async function openRunStreamAsUser(body: Record<string, unknown>, who: RunFor): Promise<RunStream> {
  const preparation = await prepareRun(inputFor(body, who, true));
  if (!preparation.ok) return preparation;
  const prepared = preparation.prepared;
  const { sessionId, sessionToken, forwardBody, conversationId, agentSlug, eventType, callbackUrl } = prepared;
  // A run reported as not started is over at the data plane too, also when the runtime may have
  // taken it before the connection was lost. It ends before the caller can retry (Spaces' note has
  // one live run at a time).
  const notStarted = async (status: number, code: string, error: string, raw = false): Promise<RunStream> => {
    await cancelDataPlaneRun(sessionId);
    return { ok: false, status, code, error, ...(raw ? { raw } : {}) };
  };

  // Cancelled while it was prepared: it gets no row, and the runtime never hears of it.
  if (who.signal?.aborted) return notStarted(502, "cancelled", "Cancelled before it started");
  if (!(await persistRunStart(prepared))) return notStarted(503, "run-not-recorded", "try again");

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
    await failRunStart(prepared, err);
    return notStarted(502, "runtime-unreachable", "Failed to reach agent service");
  }
  if (!clawRes.ok || !clawRes.body) {
    const errText = await clawRes.text().catch(() => "");
    log.error(`[run-control] claw SSE returned ${clawRes.status} (sessionId=${sessionId}): ${replyForLog(errText)}`);
    await failRunStart(prepared, errText || `HTTP ${clawRes.status}`);
    return notStarted(clawRes.status || 502, "runtime-refused", errText || "Failed to reach agent service", !!errText);
  }

  await persistUserMessage(prepared);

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

  return { ok: true, sessionId, task: prepared.task, stream };
}

/** Start a run and read its stream to the end with `opts.handlers`; throws if the start is refused. */
export async function consumeRunStream(
  body: Record<string, unknown>,
  who: RunFor,
  opts: Omit<ConsumeClawStreamOptions, "url" | "body" | "extraHeaders">,
): Promise<ConsumeClawStreamResult> {
  const opened = await openRunStream(body, { ...who, ...(opts.signal ? { signal: opts.signal } : {}) });
  if (!opened.ok) {
    const message = `Claw SSE upstream returned ${opened.status}: ${opened.error.slice(0, 500)}`;
    // A refusal's text reaches the page, which acts on some of them (approval-required).
    throw opened.raw ? new Error(message) : new HttpError(opened.status, message);
  }
  return consumeAlreadyOpenStream(opened.stream, opts.handlers, opts.onSeqGap, opts.artifactContext);
}

export interface RunControlResult {
  status: number;
  body: Record<string, unknown>;
}

async function controlRun(action: "cancel" | "interrupt-with-reply", sessionId: string, userId: string): Promise<RunControlResult> {
  if (!sessionId) return { status: 400, body: { success: false, error: "sessionId is required" } };
  if (!userId.trim()) return { status: 400, body: { success: false, error: "the run's user is required" } };
  // A stopped brain build batch must not start the next one, whatever its run reports at the end.
  await noteRunStopped(sessionId, action);
  const url = `${CONFIG.xyneClawUrl}/run/${encodeURIComponent(sessionId)}/${action}`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // The runtime takes the person from the signed `act`; one from before that reads x-user-id.
        [SERVICE_ASSERTION_HEADER]: signServiceAssertion("xyne-claw", "POST", new URL(url).pathname, { act: userId.trim() }),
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
 * Cancel `userId`'s run. The runtime aborts the run; the data plane is what
 * makes it stop, and only for the run's owner (any of `userIds`): by the run's row, or with no row
 * by the person its token names. The row is looked up first: a teammate sees it only while it runs
 * (acl/policies/agent-run.ts threadRuns).
 */
export async function cancelRun(sessionId: string, userId: string, userIds: string[] = [userId]): Promise<RunControlResult> {
  const owners = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))];
  const owned = owners.length
    ? await prisma.agentRun
        .findFirst({ where: { sessionId, userId: { in: owners } }, select: { sessionId: true } })
        .catch((err: unknown) => {
          // Best-effort: the claw cancel below still goes out. A backstop refusal lands here too, so say so.
          log.warn(`[cancelRun] run lookup failed sessionId=${sessionId}: ${errMsg(err)}`);
          return null;
        })
    : null;
  const result = await controlRun("cancel", sessionId, userId);
  const stopped = await (owned ? cancelDataPlaneRun(sessionId) : cancelDataPlaneRun(sessionId, owners));
  if (!stopped) log.warn(`[cancelRun] no run of its owner cancelled at the data plane sessionId=${sessionId}`);
  // The runtime couldn't be reached, but the run has ended.
  if (stopped && result.status === 502) return { status: 200, body: { success: true, sessionId } };
  return result;
}

/** For `userId`, who may be a teammate of the run's person: ask the run to post a partial reply, then take the queued follow-up. */
export function interruptRun(sessionId: string, userId: string): Promise<RunControlResult> {
  return controlRun("interrupt-with-reply", sessionId, userId);
}

/**
 * Forget a conversation's runtime session (the `/clear` command). From Spaces with `signed`: the
 * runtime clears only what the data plane reads from the message's device signature.
 */
export async function clearSession(body: Record<string, unknown>): Promise<RunControlResult> {
  const url = `${CONFIG.xyneClawUrl}/clear-session`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-claw", "POST", url) },
      body: JSON.stringify(body),
    }, { timeoutMs: SESSION_CHANGE_TIMEOUT_MS });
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

/** xyne-claw's reply. */
const CloneReply = z
  .object({ success: z.boolean(), error: z.string(), targetExisted: z.boolean() })
  .partial()
  .catch({});

export interface CloneSessionArgs {
  agent: { id: string; orgId: string; slug: string };
  /** The person's canonical id, whose device signs. */
  userId: string;
  conversationId: string;
  /** The session to copy: the conversation's own, or a branch's (routes/lib/branching.ts). */
  source: string;
  /** The new branch's session, or with `fork` the conversation the whole session goes to. */
  target: string;
  /** A fork, with the reference ids the copied chat rows hold, copied with the transcript's own. */
  fork?: { refs?: string[] };
  /** The person's device asking for this copy. A branch: the signature of the turn's run. A fork:
   *  op "refs-copy", or the fork tool's approval. */
  deviceSignature: string | undefined;
}

/**
 * Copy a conversation's runtime session: into a new branch of the chat, up to its last user
 * message, or whole into another conversation of the same person and agent (`fork`). claw-auth
 * doesn't own the session files, so xyne-claw makes the copy, once the data plane has told it that
 * the person's device asked for it; without that the error is RUN_APPROVAL_REQUIRED, as a run's.
 */
export async function cloneSession(args: CloneSessionArgs): Promise<{ success: boolean; error?: string; targetExisted?: boolean }> {
  const { agent, userId, conversationId, source, target, fork, deviceSignature } = args;
  if (!deviceSignature) return { success: false, error: RUN_APPROVAL_REQUIRED };
  const url = `${CONFIG.xyneClawUrl}/clone-session`;
  try {
    const clawRes = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-claw", "POST", url) },
      body: JSON.stringify({
        sourceConversationId: buildSandboxStoreKey(userId, source, agent.slug),
        targetConversationId: buildSandboxStoreKey(userId, target, agent.slug),
        branchMode: fork ? "full" : "beforeLastUser",
        signed: { scopeToken: signedRequestScopeToken(agent, userId, conversationId), deviceSignature },
        ...(fork
          ? {
              // Same person and agent, another conversation: the copy is re-sealed for it.
              encryptionTransferToken: encryptionTransferToken(agent.orgId, { userId, agentId: agent.id }, conversationId, target),
              ...(fork.refs?.length ? { refs: fork.refs } : {}),
            }
          : {}),
      }),
    }, { timeoutMs: SESSION_CHANGE_TIMEOUT_MS });
    const body = CloneReply.parse(await clawRes.json().catch(() => ({})));
    // The data plane's reason for refusing the signature, as start-run.ts reads a run's.
    if (clawRes.status === 403 && /^(device|signature|spaces-agent)/.test(body.error ?? "")) {
      log.warn(`[run-control] clone-session of ${conversationId} refused: ${body.error}`);
      return { success: false, error: RUN_APPROVAL_REQUIRED };
    }
    if (!clawRes.ok) return { success: false, error: body.error ?? `clone-session HTTP ${clawRes.status}` };
    if (body.success !== true) return { success: false, error: body.error ?? "clone-session failed" };
    return { success: true, ...(body.targetExisted ? { targetExisted: true } : {}) };
  } catch (err) {
    log.error(`[run-control] clone-session forward failed: ${errMsg(err)}`);
    return { success: false, error: "Failed to reach agent service" };
  }
}
