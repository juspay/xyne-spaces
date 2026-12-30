/**
 * A run's callbacks to claw-auth itself, as function calls. A run's result or progress, a relayed
 * reply or a forwarded result can target one of claw-auth's own URLs (one it handed the runtime);
 * claw-auth never sends itself a request for it. Each call here makes the checks its route makes
 * (the run's token against the session the request names, requireResultToken), acts as that run
 * as its route's gate does, opens the body as its route does, then calls the function the route
 * calls. Route modules load on first use: they import this one.
 */
import { errorForLog } from "xyne-claw-shared/log-fields";
import { createLogger } from "../logger.js";
import { runAs, type Principal } from "../acl/principal.js";
import { runPrincipal, storedRunPrincipal } from "../acl/identity.js";
import { AGENT_RUN_USER } from "./agent-owned-run.js";
import { checkResultCallbackToken, type SessionTokenPayload } from "./session-tokens.js";
import { revealForDelivery, storedAnswer } from "./reveal-answer.js";
import { isOwnUrl, type CallbackReply } from "./internal-service-auth.js";
import { errMsg } from "./errors.js";
import type { RunResultPayload } from "../routes/webhook.js";
import type { ScheduledJobResultPayload } from "../routes/scheduled-jobs.js";
import type { AgentChatCallbackAt } from "../routes/agent-chat.js";

const log = createLogger("run-callbacks");

/**
 * The run a call is for: the ids claw-auth already holds for it (it would have minted its token
 * from them), or the run's own token, checked as the result routes check it (requireResultToken).
 */
export type CallbackRun =
  | { sessionId: string; userId: string; agentSlug?: string | null | undefined }
  | { token: string; sessionId: string };

/** What a callback answers, and the work it goes on with once answered (its route acks first). */
export interface CallbackOutcome {
  status: number;
  body: unknown;
  after?: () => Promise<void>;
}

/** The run a call acts as: its session, user and agent (and its token's app, when it came with one). */
type RunClaims = Pick<SessionTokenPayload, "sid" | "uid" | "aslug" | "appid" | "org">;

type Body = Record<string, unknown>;

const ACK = { status: 200, body: { success: true } } as const;
const UNREVEALED: CallbackOutcome = { status: 503, body: { success: false, error: "Could not read the answer from the data plane" } };

/** The run, when it is the run of `sessionId` (the session the request names); else why not. */
function claimsOf(run: CallbackRun, sessionId: string): RunClaims | string {
  if ("token" in run) {
    const check = checkResultCallbackToken(run.token, sessionId);
    return check.ok ? check.run : check.reason;
  }
  if (!sessionId || run.sessionId !== sessionId) return "sid-mismatch";
  return { sid: run.sessionId, uid: run.userId, ...(run.agentSlug ? { aslug: run.agentSlug } : {}) };
}

/** The body as a request carries it: the same values the route would parse. */
function asJson(body: unknown): Body {
  return (body === undefined ? {} : JSON.parse(JSON.stringify(body))) as Body;
}

/** The session a body names, as requireResultToken reads `req.body.sessionId`. */
function namedSession(body: Body): string {
  return typeof body["sessionId"] === "string" ? body["sessionId"] : "";
}

/**
 * `fn` as the run, once it is the run of the session the request names (`sessionOf`). Its
 * after-work goes on once it answers, as the route goes on after its ack; a throw is the 500
 * the route's error handler answers.
 */
async function asRun(
  run: CallbackRun,
  body: unknown,
  sessionOf: (body: Body) => string,
  fn: (claims: RunClaims, body: Body) => Promise<CallbackOutcome>,
): Promise<CallbackOutcome> {
  const parsed = asJson(body);
  const sessionId = sessionOf(parsed);
  const claims = claimsOf(run, sessionId);
  if (typeof claims === "string") {
    log.warn(`[result-token] rejecting result (session=${sessionId || "?"}): ${claims}`);
    return { status: 401, body: { success: false, error: `session token ${claims}` } };
  }
  let principal;
  try {
    principal = await principalFor(claims, !("token" in run));
  } catch (err) {
    log.error(`[run-callbacks] ${claims.sid}: could not read the run's person: ${errorForLog(err)}`);
    return { status: 503, body: { success: false, error: errMsg(err) } };
  }
  return runAs(principal, () => settle(claims.sid, () => fn(claims, parsed)));
}

/** A run's principal, kept for a minute: a change to its person's ids or org reaches its next callbacks. */
const PRINCIPAL_TTL_MS = 60_000;
const principals = new Map<string, { principal: Principal; at: number }>();

/**
 * As the run, as requireResultToken enters it (acl/identity.ts runPrincipal), built once per run.
 * Ids with no token (`tokenless`) for an agent's own run carry no app to find its org by: the
 * run's row names it.
 */
async function principalFor(claims: RunClaims, tokenless: boolean): Promise<Principal> {
  const key = JSON.stringify([claims.sid, claims.uid, claims.aslug ?? "", claims.appid ?? "", claims.org ?? "", tokenless]);
  const hit = principals.get(key);
  if (hit && Date.now() - hit.at < PRINCIPAL_TTL_MS) return hit.principal;
  const now = Math.floor(Date.now() / 1000);
  const stored = tokenless && claims.uid === AGENT_RUN_USER ? await storedRunPrincipal(claims.sid, { userId: claims.uid, agentSlug: claims.aslug }) : undefined;
  const principal = stored ?? (await runPrincipal({ v: 1, iat: now, exp: now, ...claims }));
  principals.delete(key);
  principals.set(key, { principal, at: Date.now() });
  if (principals.size > 5000) principals.delete(principals.keys().next().value!);
  return principal;
}

async function settle(label: string, fn: () => Promise<CallbackOutcome>): Promise<CallbackOutcome> {
  try {
    const out = await fn();
    out.after?.().catch((err) => log.error(`[run-callbacks] ${label}: ${errMsg(err)}`));
    return { status: out.status, body: out.body };
  } catch (err) {
    log.error(`[run-callbacks] ${label}: ${errorForLog(err)}`);
    return { status: 500, body: { success: false, error: errMsg(err) } };
  }
}

/** The body as stored and as delivered (revealAnswerBody), or undefined when the data plane can't. */
async function revealedAnswer(body: Body, keepFiles = false): Promise<{ stored: Body; delivered: Body } | undefined> {
  const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : undefined;
  try {
    const stored = await storedAnswer(sessionId, body);
    return { stored, delivered: await revealForDelivery(sessionId, stored, { keepFiles }) };
  } catch (err) {
    log.error(`[reveal-answer] session=${sessionId ?? "?"}: ${errMsg(err)}`);
    return undefined;
  }
}

/** POST /webhook/result. */
export function runResult(run: CallbackRun, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (_claims, b) => {
    const answer = await revealedAnswer(b, true);
    if (!answer) return UNREVEALED;
    const { handleRunResult } = await import("../routes/webhook.js");
    return { ...ACK, after: () => handleRunResult(answer.stored as RunResultPayload, answer.delivered as RunResultPayload) };
  });
}

/** POST /webhook/progress. */
export function runProgress(run: CallbackRun, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const { handleRunProgress } = await import("../routes/webhook.js");
    return { ...ACK, after: () => handleRunProgress({ ...b, sessionId: claims.sid }) };
  });
}

/** POST /webhook/agent-conversation/:sessionId/progress: the run of the path's session. */
export function agentConversationProgress(run: CallbackRun, sessionId: string, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, () => sessionId, async (_claims, b) => {
    const { relayAgentConversationProgress } = await import("./agent-conversation.js");
    await relayAgentConversationProgress(sessionId, b);
    return ACK;
  });
}

/** POST /scheduled-jobs/:id/result. */
export function scheduledJobResult(run: CallbackRun, jobId: string, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const answer = await revealedAnswer(b, true);
    if (!answer) return UNREVEALED;
    const { handleScheduledJobResult } = await import("../routes/scheduled-jobs.js");
    return handleScheduledJobResult(claims, jobId, answer.stored as ScheduledJobResultPayload, answer.delivered as ScheduledJobResultPayload);
  });
}

/** POST /internal/agent-chat/:slug/chat/:convId/progress. */
export function agentChatProgress(run: CallbackRun, at: AgentChatCallbackAt, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const { handleAgentChatProgress } = await import("../routes/agent-chat.js");
    return handleAgentChatProgress(claims.sid, at, b);
  });
}

/** POST /internal/agent-chat/:slug/chat/:convId/callback. */
export function agentChatCallback(run: CallbackRun, at: AgentChatCallbackAt, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const answer = await revealedAnswer(b);
    if (!answer) return UNREVEALED;
    const { handleAgentChatCallback } = await import("../routes/agent-chat.js");
    return handleAgentChatCallback(claims.sid, at, answer.stored, answer.delivered);
  });
}

/** POST /internal/run-stream/:streamId/progress. */
export function runStreamProgress(run: CallbackRun, streamId: string, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const { handleRunStreamProgress } = await import("../routes/run-stream.js");
    return handleRunStreamProgress(claims.sid, streamId, b);
  });
}

/** POST /internal/run-stream/:streamId/callback. */
export function runStreamCallback(run: CallbackRun, streamId: string, body: unknown): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const answer = await revealedAnswer(b);
    if (!answer) return UNREVEALED;
    const { handleRunStreamCallback } = await import("../routes/run-stream.js");
    return handleRunStreamCallback(claims.sid, streamId, answer.stored, answer.delivered);
  });
}

/** POST /internal/desk-canvas/callback/:canvasId: only the run generating the canvas (acl/policies/runtime.ts canvasRun). */
export function deskCanvasCallback(run: CallbackRun, canvasId: string, body: unknown, runId?: string): Promise<CallbackOutcome> {
  return asRun(run, body, namedSession, async (claims, b) => {
    const { isCanvasRun } = await import("./callback-binding.js");
    if (!(await isCanvasRun(claims.sid, canvasId))) return { status: 404, body: { success: false, error: "Not found" } };
    const { handleDeskCanvasCallback } = await import("./desk-canvas-callback.js");
    return { status: 200, body: await handleDeskCanvasCallback(canvasId, b, runId) };
  });
}

/** GET /sessions/:sessionId/mcp/tools: the run's own listing. */
export async function sessionMcpTools(run: { sessionId: string; userId: string; agentSlug?: string | null | undefined }): Promise<CallbackOutcome> {
  try {
    const { listSessionMcpTools } = await import("../routes/mcp.js");
    const listed = await listSessionMcpTools({ userId: run.userId, sessionId: run.sessionId, agentSlug: run.agentSlug ?? undefined });
    return { status: 200, body: { success: true, ...listed } };
  } catch (err) {
    log.error("[mcp/tools] error:", err);
    return { status: 500, body: { success: false, error: "Internal server error" } };
  }
}

type Params = Record<string, string>;

function chatAt(params: Params, query: URLSearchParams): AgentChatCallbackAt {
  return { slug: params["slug"]!, convId: params["convId"]!, callbackId: query.get("callbackId") ?? undefined };
}

/** claw-auth's callback URLs a run may be handed, under /claw/api/v1, and the call each makes. */
const OWN_CALLBACKS: ReadonlyArray<[string, (run: CallbackRun, params: Params, query: URLSearchParams, body: unknown) => Promise<CallbackOutcome>]> = [
  ["/webhook/result", (run, _p, _q, body) => runResult(run, body)],
  ["/webhook/progress", (run, _p, _q, body) => runProgress(run, body)],
  ["/webhook/agent-conversation/:sessionId/progress", (run, p, _q, body) => agentConversationProgress(run, p["sessionId"]!, body)],
  ["/scheduled-jobs/:id/result", (run, p, _q, body) => scheduledJobResult(run, p["id"]!, body)],
  ["/internal/agent-chat/:slug/chat/:convId/progress", (run, p, q, body) => agentChatProgress(run, chatAt(p, q), body)],
  ["/internal/agent-chat/:slug/chat/:convId/callback", (run, p, q, body) => agentChatCallback(run, chatAt(p, q), body)],
  ["/internal/run-stream/:streamId/progress", (run, p, _q, body) => runStreamProgress(run, p["streamId"]!, body)],
  ["/internal/run-stream/:streamId/callback", (run, p, _q, body) => runStreamCallback(run, p["streamId"]!, body)],
  ["/internal/desk-canvas/callback/:canvasId", (run, p, q, body) => deskCanvasCallback(run, p["canvasId"]!, body, q.get("runId") ?? undefined)],
];

const BASE = "/claw/api/v1";

function matchPath(template: string, path: string): Params | undefined {
  const want = template.split("/").filter(Boolean);
  const got = path.split("/").filter(Boolean);
  if (want.length !== got.length) return undefined;
  const params: Params = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    const g = got[i]!;
    if (w.startsWith(":")) params[w.slice(1)] = decodeURIComponent(g);
    else if (w !== g) return undefined;
  }
  return params;
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`run-callbacks: ${what} timed out after ${ms}ms`)), ms);
    timer.unref?.();
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * A run's POST to claw-auth's own `url` (lib/internal-service-auth.ts postRunCallback): the call
 * its route makes, by path. Throws for a URL that isn't claw-auth's or a path not listed above,
 * and, like a fetch with a timeout, when the call doesn't answer within `timeoutMs`.
 */
export async function postOwnCallback(run: CallbackRun, url: string, body: unknown, opts: { timeoutMs?: number } = {}): Promise<CallbackReply & { body: unknown }> {
  if (!isOwnUrl(url)) throw new Error("run-callbacks: not a claw-auth URL");
  const target = new URL(url);
  const path = target.pathname.startsWith(`${BASE}/`) ? target.pathname.slice(BASE.length) : undefined;
  let found: { call: (typeof OWN_CALLBACKS)[number][1]; params: Params } | undefined;
  for (const [template, call] of OWN_CALLBACKS) {
    const params = path ? matchPath(template, path) : undefined;
    if (params) {
      found = { call, params };
      break;
    }
  }
  if (!found) throw new Error(`run-callbacks: no callback at POST ${target.pathname}`);
  const work = found.call(run, found.params, target.searchParams, body);
  const out = opts.timeoutMs ? await withTimeout(work, opts.timeoutMs, `POST ${target.pathname}`) : await work;
  const text = out.body === undefined ? "" : JSON.stringify(out.body);
  return { ok: out.status >= 200 && out.status < 300, status: out.status, body: out.body, text: async () => text };
}
