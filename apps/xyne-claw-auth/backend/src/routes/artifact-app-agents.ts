/**
 * Claw agent runs triggered from inside an artifact app.
 *
 * An app is a React project running in a bundler-origin iframe with no cookies
 * and no network. It cannot call an agent itself; it asks the dashboard, which
 * calls this router as the viewer. Three properties are load-bearing:
 *
 *  - **The run is DETACHED.** We dispatch with `detached: true` and return the
 *    ids immediately. Nothing holds a connection open, so closing the app,
 *    switching threads or reloading the tab cannot kill a run that takes the
 *    usual 200-420s. This is the same dispatch scheduled jobs and Slack use.
 *
 *  - **Persistence is INHERITED, not reimplemented.** `callbackUrl` and
 *    `progressUrl` point at agent-chat's own internal handlers, so an app run
 *    gets the identical machinery a chat turn gets: answer-so-far persisted on a
 *    ~1s debounce, tool invocations merged under an advisory lock, the terminal
 *    write guarded by a Redis SETNX, and every event republished on the live
 *    bus. Those handlers take the placeholder from the run bound to the stream
 *    (lib/callback-binding.ts) because a callback may land on a pod that never held the SSE — a dispatch
 *    with no SSE consumer at all is just the limiting case of that.
 *
 *  - **The prompt comes sealed.** The browser asks GET /intake which agent and conversation the
 *    run is for and the key to seal to, then sends POST /runs the sealed prompt with its device
 *    signature and transit key, as a chat turn does (lib/transit.ts). Rows hold markers, which
 *    the viewer's browser opens; the answer is never opened here.
 *
 *  - **Resync needs no client state.** The conversation id is a pure function of
 *    (app, viewer, runKey), so a reopened app finds work it started an hour ago
 *    by asking for that key, and attaches to the existing /live stream.
 *
 * The agent ACL here is deliberately STRICTER than `/run` and `/agent-chat`,
 * which check only org + enabled. App code is model-authored and publishable, so
 * an unvalidated slug from it is not comparable to a human typing one. We use
 * the same predicate agent-to-agent delegation uses — a callee cannot be invoked
 * unless the running user could invoke it directly.
 */

import { Router, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { hasAnyMarker } from "xyne-claw-shared/text-refs";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { getRequesterId, getOrgId, isAgentAdmin } from "../middleware/agent-acl.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import { visibleAgentWhereForRunningUser } from "../lib/callable-agent-resolver.js";
import { resolveAgentProviderConfigs } from "../lib/agent-provider-config.js";
import { resolveFastMode } from "../lib/fast-mode.js";
import { agentRunRepository, chatMessageRepository, chatAttachmentRepository } from "../repositories/index.js";
import { bindRun, unbindRun } from "../lib/callback-binding.js";
import { discardChatRun, failChatRun, mintChatSessionId, recordRunTask } from "../lib/chat-run-record.js";
import { lostSessions, ownedSessions } from "../lib/agent-run-health.js";
import { publishLiveEvent } from "../lib/live-conversation-bus.js";
import { citationTokensOf, DataPlaneError } from "../lib/data-plane.js";
import { RUN_APPROVAL_REQUIRED } from "../lib/approval-retry.js";
import { browserRunFromRequest, PLATFORM_TEXT, REFRESH_REQUIRED, sealedTaskFromBody, sealedTurnMessage, type BrowserRun } from "../lib/transit.js";
import { taskIntakeFor } from "../lib/turn-text.js";
import { errMsg } from "../lib/errors.js";
import { guard } from "../acl/guard.js";
import * as org from "../acl/policies/org.js";
import * as artifactApp from "../acl/policies/artifact-app.js";
import { claimAtCreation, ownerOf } from "../acl/policies/conversation.js";
import { personInOrg } from "../acl/principal.js";
import { createLogger } from "../logger.js";
import { cancelRun, runFor } from "../lib/run-control.js";
import { runErrorClass } from "../lib/run-error-class.js";

const log = createLogger("artifact-app-agents");
export const artifactAppAgentsRouter: Router = Router();

const VISIBILITY_WORKSPACE = "WORKSPACE";

/** The longest box a prompt makes: 8000 characters (the dashboard's limit) of at most 3 UTF-8 bytes, with the IV and tag, as base64url. */
const MAX_SEALED_PROMPT = Math.ceil(((8000 * 3 + 28) * 4) / 3);
const RUN_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Runs a viewer may start per hour, across every app. Cost guard, not a
 *  permission: a run costs ~3 orders of magnitude more than a write. */
const RUNS_PER_HOUR = 30;
const RATE_WINDOW_SECONDS = 3600;

/** Statuses that mean "this key is busy". A second run on a busy key is refused
 *  rather than queued — it would otherwise race the first into the runtime's
 *  session lock. */
const ACTIVE_STATUSES = ["pending", "running"];

/** How long a run may sit "pending" before we call the dispatch dead. */
const STALE_DISPATCH_MS = 2 * 60 * 1000;

/**
 * How long a row whose run has no `AgentRun` may claim to be "running". With one, the run is
 * lost by the monitor's rule (lib/agent-run-health.ts lostSessions): a run may take hours.
 */
const UNRECORDED_RUN_MS = CONFIG.runRecoveryTimeoutMs;

/** Holds the time between finding a thread free and writing its row; expires if the pod dies. */
const START_LOCK_MS = 30_000;
const START_LOCK_POLL_MS = 100;
const RELEASE_LOCK = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/**
 * Conversation id for a run. Stable per (app, viewer, key) so repeat runs
 * continue ONE thread and /live + /messages both attach to it.
 *
 * The `app_` prefix is load-bearing twice over: the runtime keys its recursion
 * guard off it, and `GET /agent-chat/:slug/conversations` filters it out so app
 * threads never surface in the user's chat history. The user id is hashed
 * because this string is not private — it reaches the browser and the claw log.
 */
function conversationIdFor(ownerKey: string, userId: string, runKey: string): string {
  const who = createHash("sha256").update(userId).digest("hex").slice(0, 12);
  return `app_${ownerKey}_${who}_${runKey}`;
}

/** Which run: the app, the agent asked for and the thread. The prompt comes beside it, sealed. */
const runTarget = z.object({
  appId: z.string().min(1).optional(),
  attachmentId: z.string().min(1).optional(),
  agentSlug: z.string().trim().min(1).optional(),
  key: z.string().trim().regex(RUN_KEY_RE).optional(),
});

function badRequest(res: Response, parsed: z.ZodSafeParseError<unknown>): void {
  res.status(400).json({ success: false, error: "ValidationError", details: parsed.error.flatten() });
}

/**
 * Rate limit keyed on the VIEWER, not the app or the IP: the cost lands on
 * whoever's identity the run executes under, and one person hopping between apps
 * is the same spend as one app in a loop. Mirrors routes/cli-auth.ts.
 */
async function takeQuota(userId: string): Promise<{ over: boolean; giveBack: () => Promise<void> }> {
  // The hour is in the key, so a slot given back is always the hour's it was taken from.
  const key = `artifact-app-agents:rate:${userId}:${Math.floor(Date.now() / (RATE_WINDOW_SECONDS * 1000))}`;
  try {
    const redis = redisService.getConnection();
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 2 * RATE_WINDOW_SECONDS);
    const giveBack = async (): Promise<void> => {
      await redis.decr(key).catch((err: unknown) => log.warn(`rate limit not given back for ${userId}: ${errMsg(err)}`));
    };
    const over = count > RUNS_PER_HOUR;
    // A start over the limit takes no slot.
    if (over) await giveBack();
    return { over, giveBack };
  } catch (err) {
    // Redis down must not take the feature down; the other limits still hold.
    log.warn(`rate limit check failed for ${userId}: ${String(err)}`);
    return { over: false, giveBack: async () => undefined };
  }
}

/** One start at a time per thread, across pods, so a second one sees the first one's row; `busy` when the first doesn't end. */
async function withStartLock<T>(conversationId: string, fn: () => Promise<T>, busy: () => T): Promise<T> {
  const redis = redisService.getConnection();
  const key = `artifact-app-agents:starting:${conversationId}`;
  const holder = randomUUID();
  const until = Date.now() + START_LOCK_MS;
  try {
    while ((await redis.set(key, holder, "PX", START_LOCK_MS, "NX")) !== "OK") {
      if (Date.now() >= until) return busy();
      await new Promise((resolve) => setTimeout(resolve, START_LOCK_POLL_MS));
    }
  } catch (err) {
    // As for the rate limit: Redis down doesn't stop a start.
    log.warn(`starting without a lock: ${errMsg(err)}`);
  }
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE_LOCK, 1, key, holder).catch(() => undefined);
  }
}

interface AppContext {
  /** Identifies the app in the conversation id and in run attribution. */
  ownerKey: string;
  appId: string | null;
  attachmentId: string | null;
  workspaceId: string;
  /** Agents the app itself declared. Empty = the app expressed no preference. */
  declaredAgents: string[];
}

function declaredAgentsFrom(manifest: unknown): string[] {
  const agents = (manifest as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(agents)) return [];
  return agents.filter((a): a is string => typeof a === "string" && a.trim().length > 0);
}

/**
 * Resolve the app the caller is asking about, enforcing the SAME read rule as
 * `GET /artifact-apps/:id/payload`: the owner, or anyone in the workspace once
 * published. A non-owner is matched against the PINNED version, so a viewer
 * cannot reach agents declared only in an unpublished draft.
 *
 * An unsaved chat artifact is addressed by its attachment instead, which only
 * its uploader can read.
 */
async function resolveAppContext(
  input: { appId?: string | undefined; attachmentId?: string | undefined },
  requesterId: string,
  workspaceHint?: string,
): Promise<{ ok: true; ctx: AppContext } | { ok: false; status: number; error: string }> {
  if (input.appId) {
    const app = await prisma.artifactApp.findUnique({ where: { id: input.appId } });
    if (!app || app.isArchived) return { ok: false, status: 404, error: "App not found" };

    const isOwner = app.ownerUserId === requesterId;
    if (!isOwner) {
      const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-app-agents", workspaceHint);
      const sameWorkspace = workspaceId !== null && workspaceId === app.workspaceId;
      if (!sameWorkspace || app.visibility !== VISIBILITY_WORKSPACE) {
        return { ok: false, status: 403, error: "Forbidden" };
      }
    }

    const version = isOwner
      ? await prisma.artifactAppVersion.findFirst({
          where: { appId: app.id },
          orderBy: { versionNumber: "desc" },
          select: { manifest: true },
        })
      : app.publishedVersionId
        ? await prisma.artifactAppVersion.findUnique({
            where: { id: app.publishedVersionId },
            select: { manifest: true },
          })
        : null;

    return {
      ok: true,
      ctx: {
        ownerKey: app.id,
        appId: app.id,
        attachmentId: null,
        workspaceId: app.workspaceId,
        declaredAgents: declaredAgentsFrom(version?.manifest ?? null),
      },
    };
  }

  if (input.attachmentId) {
    const att = await chatAttachmentRepository.findOwned(input.attachmentId);
    if (!att) return { ok: false, status: 404, error: "Artifact not found" };
    if (att.uploaderUserId !== requesterId) return { ok: false, status: 403, error: "Forbidden" };

    const workspaceId = await getWorkspaceIdForUser(requesterId, "artifact-app-agents", workspaceHint);
    if (!workspaceId) return { ok: false, status: 409, error: "No Spaces workspace for this user" };

    const manifest = (att.metadata as { reactArtifact?: unknown } | null)?.reactArtifact ?? null;
    return {
      ok: true,
      ctx: {
        ownerKey: att.id,
        appId: null,
        attachmentId: att.id,
        workspaceId,
        declaredAgents: declaredAgentsFrom(manifest),
      },
    };
  }

  return { ok: false, status: 400, error: "appId or attachmentId is required" };
}

/**
 * Agents this viewer may drive from this app.
 *
 * Two independent narrowings, in this order:
 *   1. What the VIEWER can reach — the delegation predicate, never the app's word.
 *   2. What the APP asked for — a hint only. It can never widen (1).
 * A declared agent the viewer cannot reach simply is not in the result, so a
 * published app pinned to the author's personal agent degrades to "no agents
 * available" rather than to an authorization error deep in dispatch.
 */
async function listReachableAgents(
  userId: string,
  orgId: string,
  declaredAgents: string[],
): Promise<Array<{ slug: string; name: string; description: string; color: string }>> {
  const isAdmin = await isAgentAdmin(userId, orgId);
  const agents = await prisma.agent.findMany({
    where: {
      AND: [
        { orgId },
        { enabled: true },
        visibleAgentWhereForRunningUser(userId, isAdmin),
        ...(declaredAgents.length > 0 ? [{ slug: { in: declaredAgents } }] : []),
      ],
    },
    select: { slug: true, name: true, description: true, color: true },
    orderBy: { name: "asc" },
  });
  return agents;
}

/** GET /agents?appId=|attachmentId= — the agent picker's source of truth. */
artifactAppAgentsRouter.get("/agents", guard({ who: ["user"], check: org.member }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!requesterId || !orgId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const resolved = await resolveAppContext(
    {
      appId: typeof req.query["appId"] === "string" ? req.query["appId"] : undefined,
      attachmentId: typeof req.query["attachmentId"] === "string" ? req.query["attachmentId"] : undefined,
    },
    requesterId,
    requestWorkspaceHint(req),
  );
  if (!resolved.ok) {
    res.status(resolved.status).json({ success: false, error: resolved.error });
    return;
  }

  const agents = await listReachableAgents(requesterId, orgId, resolved.ctx.declaredAgents);
  res.json({ success: true, agents, declared: resolved.ctx.declaredAgents });
});

type ResolvedRun = {
  ctx: AppContext;
  /** The agent the run is for, in the caller's org. */
  agent: { id: string; slug: string; orgId: string; config: unknown };
  runKey: string;
  conversationId: string;
};

/** The app, agent and conversation a run is for: GET /intake names them and POST /runs starts them, by the same rules. */
async function resolveRun(
  req: Request,
  target: z.output<typeof runTarget>,
  requesterId: string,
  orgId: string,
): Promise<({ ok: true } & ResolvedRun) | { ok: false; status: number; error: string }> {
  const resolved = await resolveAppContext(target, requesterId, requestWorkspaceHint(req));
  if (!resolved.ok) return resolved;
  const { ctx } = resolved;

  // Agent choice: what the caller asked for, else what the app declared first,
  // else the viewer's first reachable agent. Every branch goes through the same
  // reachability list, so none of them can widen access.
  const reachable = await listReachableAgents(requesterId, orgId, ctx.declaredAgents);
  if (reachable.length === 0) {
    return {
      ok: false,
      status: 403,
      error: ctx.declaredAgents.length
        ? "This app uses an agent you do not have access to."
        : "You do not have access to any agents.",
    };
  }
  const chosen = target.agentSlug ? reachable.find((a) => a.slug === target.agentSlug) : reachable[0];
  if (!chosen) return { ok: false, status: 403, error: `You do not have access to the agent "${target.agentSlug}".` };

  const agentRow = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId, slug: chosen.slug } },
    select: { id: true, config: true, orgId: true },
  });
  if (!agentRow) return { ok: false, status: 404, error: "Agent not found" };

  const runKey = target.key ?? "default";
  return { ok: true, ctx, agent: { ...agentRow, slug: chosen.slug }, runKey, conversationId: conversationIdFor(ctx.ownerKey, requesterId, runKey) };
}

/**
 * GET /intake?appId=|attachmentId=&agentSlug=&key= — what the browser seals and signs a run with:
 * the agent and conversation the run is for, and the data plane's intake key with whose run it is.
 */
artifactAppAgentsRouter.get("/intake", guard({ who: ["user"], check: org.member }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!requesterId || !orgId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }
  const parsed = runTarget.safeParse(req.query);
  if (!parsed.success) return badRequest(res, parsed);
  const run = await resolveRun(req, parsed.data, requesterId, orgId);
  if (!run.ok) {
    res.status(run.status).json({ success: false, error: run.error });
    return;
  }
  try {
    const intake = await taskIntakeFor(run.agent, requesterId);
    res.json({ success: true, conversationId: run.conversationId, agentSlug: run.agent.slug, intake });
  } catch (err) {
    log.warn(`no intake key for an app run: ${errMsg(err)}`);
    const unavailable = err instanceof DataPlaneError && err.status === 503;
    res.status(unavailable ? 503 : 502).json({ success: false, error: "Could not start the agent." });
  }
});

/** POST /runs — dispatch a detached run and return its ids immediately. */
artifactAppAgentsRouter.post("/runs", guard({ who: ["user"], check: org.member }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!requesterId || !orgId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  // The prompt comes only as the box the browser sealed it in: a page that sends text is out of date.
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body["prompt"] !== undefined || body["sealedTask"] === undefined) {
    res.status(400).json({ success: false, error: REFRESH_REQUIRED });
    return;
  }
  const turn = sealedTaskFromBody(body, undefined, "prompt");
  if (!turn.ok) {
    res.status(400).json({ success: false, error: turn.error });
    return;
  }
  const { sealedTask, command } = turn;
  if (!sealedTask || sealedTask.sealed.length > MAX_SEALED_PROMPT) {
    res.status(400).json({ success: false, error: "The prompt is too long." });
    return;
  }
  const parsed = runTarget.safeParse(body);
  if (!parsed.success) return badRequest(res, parsed);
  // The viewer's device approves the run, and its answer goes to that browser's key.
  const browser: BrowserRun = { ...browserRunFromRequest(req), signed: { sealedTask, ...(command ? { command } : {}) } };
  if (!browser.deviceSignature || !browser.transitKey) {
    res.status(403).json({ success: false, error: RUN_APPROVAL_REQUIRED });
    return;
  }

  const resolved = await resolveRun(req, parsed.data, requesterId, orgId);
  if (!resolved.ok) {
    res.status(resolved.status).json({ success: false, error: resolved.error });
    return;
  }
  const { ctx, agent, runKey, conversationId } = resolved;

  // Actionable, because the alternative is a dead end: the caller can always
  // cancel the in-flight run and start again.
  const busy = (): null => {
    res.status(409).json({
      success: false,
      error: "This app is already running an agent. Wait for it to finish, or cancel it and try again.",
      code: "run_in_progress",
    });
    return null;
  };
  const claimed = await withStartLock(conversationId, async () => {
    // One in-flight run per key. Checked before the quota is spent so a user
    // hammering a busy key does not burn their hourly allowance on refusals.
    if (await hasActiveRun(conversationId, requesterId)) return busy();

    const quota = await takeQuota(requesterId);
    if (quota.over) {
      res.status(429).json({ success: false, error: "You have started too many agent runs recently. Try again later." });
      return null;
    }

    // The app's conversation is the person's running it (acl/policies/conversation.ts): never run
    // into one someone else owns.
    const runner = personInOrg(req)!;
    if (!(await claimAtCreation({ ...ownerOf(runner), id: conversationId, kind: "app" }))) {
      res.status(404).json({ success: false, error: "Not found" });
      return null;
    }

    const row = await prisma.artifactAppAgentRun.create({
      data: {
        workspaceId: ctx.workspaceId,
        orgId,
        ...(ctx.appId ? { appId: ctx.appId } : {}),
        ...(ctx.attachmentId ? { attachmentId: ctx.attachmentId } : {}),
        userId: requesterId,
        runKey,
        conversationId,
        agentSlug: agent.slug,
        prompt: "",
        status: "pending",
      },
    });
    return { quota, row };
  }, busy);
  if (!claimed) return;
  const { quota, row } = claimed;

  try {
    const dispatched = await dispatchRun({
      row,
      agentRow: agent,
      userId: requesterId,
      browser,
      conversationId,
      agentSlug: agent.slug,
      artifactAppId: ctx.appId ?? ctx.attachmentId ?? "",
      runKey,
      workspaceId: ctx.workspaceId,
    });

    res.status(202).json({
      success: true,
      run: {
        id: row.id,
        sessionId: dispatched.sessionId,
        conversationId,
        agentSlug: agent.slug,
        runKey,
        status: "running",
      },
    });
  } catch (err) {
    const errorClass = runErrorClass(errMsg(err));
    log.error(`dispatch failed appRun=${row.id}: ${errorClass}`);
    const refused = err instanceof StartRefused;
    // dispatchRun left nothing of a refused start.
    if (!refused) {
      await prisma.artifactAppAgentRun
        .update({ where: { id: row.id }, data: { status: "failed", error: errorClass } })
        .catch(() => undefined);
    }
    // No callback comes: tell a tab that follows this start, so it reads what became of it.
    if (CONFIG.liveToolCallsEnabled) {
      publishLiveEvent(conversationId, { type: "done", conversationId, agentSlug: agent.slug, userId: requesterId, status: "failed", ts: Date.now() });
    }
    if (refused) {
      await quota.giveBack();
      res.status(err.status).json({ success: false, error: err.message });
      return;
    }
    res.status(502).json({ success: false, error: "Could not start the agent." });
  }
});

const isActive = (status: string): boolean => ACTIVE_STATUSES.includes(status);

interface AppRunRow {
  id: string;
  sessionId: string | null;
  conversationId: string;
  agentSlug: string;
  runKey: string;
  prompt: string;
  status: string;
  error: string | null;
  createdAt: Date;
}

const recordOf = (sessionIds: string[]) =>
  prisma.agentRun.findMany({
    where: { sessionId: { in: sessionIds } },
    select: {
      sessionId: true,
      status: true,
      result: true,
      error: true,
      toolInvocations: true,
      currentToolLabel: true,
      startedAt: true,
      completedAt: true,
      metadata: true,
    },
  });
type RunRecord = Awaited<ReturnType<typeof recordOf>>[number];

/** An app-run row with its run's record, and what the two say together. */
interface Settled {
  row: AppRunRow;
  run: RunRecord | undefined;
  status: string;
  error: string | null;
}

/**
 * Our own `status` column is written at dispatch, at a cancel and when a row settles; the run's
 * terminal state is recorded on `AgentRun` by agent-chat's callback, which knows nothing about
 * this table. So a finished `AgentRun` wins, with its own error; but a row settled here
 * (cancelled, released) isn't reopened by an `AgentRun` nobody finished.
 */
function together(row: AppRunRow, run: RunRecord | undefined): Settled {
  if (run && !isActive(run.status)) return { row, run, status: run.status, error: run.error };
  return { row, run, status: row.status, error: row.error };
}

/** Each row's status now, written back when it settled. */
async function settleAll(rows: AppRunRow[]): Promise<Settled[]> {
  const sessionIds = rows.flatMap((r) => (r.sessionId ? [r.sessionId] : []));
  const runs = sessionIds.length ? await recordOf(sessionIds) : [];
  const bySession = new Map(runs.map((r) => [r.sessionId, r]));
  const unfinished = (status: string) => rows.flatMap((r) => {
    const run = r.sessionId && r.status === status ? bySession.get(r.sessionId) : undefined;
    return run && isActive(run.status) ? [{ ...run, ageMs: Date.now() - r.createdAt.getTime() }] : [];
  });
  const lost = await lostSessions(unfinished("running"));
  // Still "pending" past the dispatch: lost unless a pod holds the run (only our row wasn't written).
  const undispatched = unfinished("pending").filter((r) => r.ageMs > STALE_DISPATCH_MS).map((r) => r.sessionId);
  const held = await ownedSessions(undispatched);
  for (const id of undispatched) if (!held.has(id)) lost.add(id);
  return Promise.all(rows.map((row) => settle(together(row, row.sessionId ? bySession.get(row.sessionId) : undefined), lost)));
}

async function settle(now: Settled, lost: Set<string>): Promise<Settled> {
  const { row, run } = now;
  if (!isActive(row.status)) return now;
  // Only while the row is as it was read: a dispatch, a cancel or another reader may have written it since.
  const write = (data: { status: string; error?: string }) =>
    prisma.artifactAppAgentRun
      .updateMany({ where: { id: row.id, status: row.status, sessionId: row.sessionId }, data })
      .catch((err: unknown) => (log.warn(`app run ${row.id} not settled: ${errMsg(err)}`), { count: 0 }));
  if (!isActive(now.status)) {
    await write({ status: now.status });
    return now;
  }
  const ageMs = Date.now() - row.createdAt.getTime();
  // The run is lost, its dispatch died, or it was never recorded. Either way the callback is not
  // coming, so free the key.
  const gone = run ? lost.has(run.sessionId) : ageMs > (row.status === "running" ? UNRECORDED_RUN_MS : STALE_DISPATCH_MS);
  if (!gone) return now;
  const error = runErrorClass(row.status === "running" ? "The agent run stopped responding." : "Dispatch did not complete.");
  const { count } = await write({ status: "failed", error });
  if (count > 0) log.warn(`released stuck app run ${row.id} (session=${row.sessionId ?? "none"}, age=${Math.round(ageMs / 1000)}s)`);
  // The result may have come meanwhile: read both again before saying it failed.
  const fresh = (await prisma.artifactAppAgentRun.findUnique({ where: { id: row.id } })) ?? row;
  return together(fresh, fresh.sessionId ? (await recordOf([fresh.sessionId]))[0] : undefined);
}

/** Is a run for this key genuinely still going? */
async function hasActiveRun(conversationId: string, userId: string): Promise<boolean> {
  const candidates = await prisma.artifactAppAgentRun.findMany({ where: { conversationId, userId, status: { in: ACTIVE_STATUSES } } });
  return (await settleAll(candidates)).some((c) => isActive(c.status));
}

/** Refused before any run, for a reason the browser acts on: `message` is what it is told. */
class StartRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Approve this browser, or send again (a changed intake key, a box not verified); undefined for any other failure. */
const refusalText = (error: string | undefined): string | undefined =>
  error === RUN_APPROVAL_REQUIRED ? error : sealedTurnMessage(error);

/**
 * Fire the run at xyne-claw.
 *
 * Mirrors queue/scheduled-jobs-worker.ts, which is the reference implementation
 * for a detached run that carries the agent's own config and provider. The three
 * deliberate differences are noted inline.
 */
async function dispatchRun(input: {
  row: { id: string };
  agentRow: { id: string; config: unknown; orgId: string };
  userId: string;
  /** The sealed prompt, the viewer's device signature and the browser key the answer goes to. */
  browser: BrowserRun;
  conversationId: string;
  agentSlug: string;
  artifactAppId: string;
  runKey: string;
  /** The app's workspace: the run's, on its row and its token. */
  workspaceId: string;
}): Promise<{ sessionId: string }> {
  const { providerConfigs, providerOrder, parent: providerParent } = await resolveAgentProviderConfigs(
    input.agentRow,
    { headlessBulk: true },
  );
  const fastModeEnabled = await resolveFastMode(input.conversationId, input.agentSlug, input.agentRow.config);

  // Pre-create the two rows a chat turn creates, because we reuse agent-chat's
  // callback: the placeholder's id is what the callback finalizes, and its
  // "running" state is what /live replays as `partial` to a mid-run joiner.
  const userMsg = await chatMessageRepository.create({
    conversationId: input.conversationId,
    agentSlug: input.agentSlug,
    userId: input.userId,
    role: "user",
    content: "",
    status: "failed", // until the run's marker is written: not sent yet
    orgId: input.agentRow.orgId,
  });
  const assistantMsg = await chatMessageRepository.create({
    conversationId: input.conversationId,
    agentSlug: input.agentSlug,
    userId: input.userId,
    role: "assistant",
    content: "",
    status: "running",
    orgId: input.agentRow.orgId,
  });

  const callbackId = randomUUID();
  const base = `${CONFIG.internalUrl}/claw/api/v1/internal/agent-chat/${encodeURIComponent(input.agentSlug)}/chat/${encodeURIComponent(input.conversationId)}`;
  const query = `callbackId=${callbackId}`;

  // The run's session, chosen here so its stream is bound before it starts (lib/callback-binding.ts).
  const sessionId = mintChatSessionId();
  const binding = { sid: sessionId, userId: input.userId, orgId: input.agentRow.orgId, conversationId: input.conversationId, agentSlug: input.agentSlug, assistantMessageId: assistantMsg.id };
  const dispatchPayload = {
    sessionId,
    userId: input.userId,
    task: "",
    agentSlug: input.agentSlug,
    orgId: input.agentRow.orgId,
    conversationId: input.conversationId,
    workspaceId: input.workspaceId,
    traceId: input.conversationId,
    callbackUrl: `${base}/callback?${query}`,
    progressUrl: `${base}/progress?${query}`,
    // Replaying a completed run instead of re-executing it, if the result
    // callback is ever lost. Keyed on the app-run row, which is unique per run.
    idempotencyKey: `artifact_app_${input.row.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128),
    // (1) No connection is held. The run outlives the app, the dialog and the tab.
    detached: true,
    // (2) The recursion marker. xyne-claw strips create-app and schedule-task
    //     for these runs — an app must not be able to build another app or arm
    //     a cron. The conversationId "app_" prefix is the fallback signal.
    eventType: "artifact_app",
    // (3) We persist the ChatMessages and the AgentRun ourselves (with
    //     triggerSource "app"), so the run start must not also insert one and
    //     race us to the unique sessionId. Same opt-out agent-chat uses.
    __persistedByCaller: true,
    ...(input.agentRow.config ? { agentConfig: stripCreateApp(input.agentRow.config) } : {}),
    ...(providerParent ? { provider: providerParent } : {}),
    ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
    ...(providerOrder.length > 1 ? { providerOrder } : {}),
    fastMode: fastModeEnabled,
  };

  // What finds the run and its record go first, as a chat turn's do: its result may come before the dispatch returns.
  const start = async () => {
    await bindRun(callbackId, binding);
    await prisma.artifactAppAgentRun.update({ where: { id: input.row.id }, data: { sessionId } });
    await agentRunRepository.start({
      sessionId,
      userId: input.userId,
      agentSlug: input.agentSlug,
      orgId: input.agentRow.orgId,
      triggerSource: "app",
      task: "",
      conversationId: input.conversationId,
      // Attribution: what makes a run traceable back to the app that issued it
      // from the Agent Control Center.
      metadata: { artifactAppId: input.artifactAppId, runKey: input.runKey, appRunId: input.row.id },
      workspaceId: input.workspaceId,
      fastMode: fastModeEnabled,
    });
    return runFor(dispatchPayload, {
      userId: input.userId,
      browser: input.browser,
      onTask: async (marker, command) => {
        await Promise.all([
          recordRunTask({ sessionId, userId: input.userId, userMessageId: userMsg.id }, marker, command),
          prisma.artifactAppAgentRun.update({ where: { id: input.row.id }, data: { prompt: marker } }),
        ]);
      },
    });
  };
  const body = await start().catch((err: unknown) => ({ ok: false as const, status: 500, error: errMsg(err) }));
  if (!body.ok) {
    const refusal = refusalText(body.error);
    if (!refusal) {
      await failChatRun(sessionId, body.error);
      await chatMessageRepository
        .update(assistantMsg.id, { status: "failed", content: PLATFORM_TEXT.startFailed })
        .catch(() => undefined);
    } else {
      // Nothing ran and the browser sends again: take back all that was written for the run.
      const undone = await Promise.allSettled([
        chatMessageRepository.deleteById(userMsg.id),
        chatMessageRepository.deleteById(assistantMsg.id),
        unbindRun(callbackId),
        discardChatRun(sessionId),
        prisma.artifactAppAgentRun.delete({ where: { id: input.row.id } }),
      ]);
      for (const u of undone) if (u.status === "rejected") log.warn(`refused start not cleaned up appRun=${input.row.id}: ${errMsg(u.reason)}`);
    }
    if (refusal) throw new StartRefused(body.status, refusal);
    throw new Error(body.error || `HTTP ${body.status}`);
  }

  // The run goes on whether or not this is written: its row already names it.
  await prisma.artifactAppAgentRun
    .update({ where: { id: input.row.id }, data: { sessionId: body.sessionId, status: "running" } })
    .catch((err: unknown) => log.warn(`app run ${input.row.id} not marked running: ${errMsg(err)}`));

  return { sessionId: body.sessionId };
}

/**
 * Remove create-app and its read-back tool from the agent's selected custom
 * tools before dispatch.
 *
 * This is the WEAKER half of the recursion guard and cannot stand alone: an
 * agent with no `tools` key gets every tool by default (see parseToolsConfig),
 * so there would be nothing here to filter. The authoritative guard is the
 * tool-name filter in xyne-claw's run.ts, keyed on eventType. This exists so the
 * agent is never even offered the tool in the common case.
 */
function stripCreateApp(config: unknown): unknown {
  const cfg = config as { tools?: { custom?: unknown } } | null;
  const custom = cfg?.tools?.custom;
  if (!Array.isArray(custom)) return config;
  return {
    ...(cfg as object),
    tools: {
      ...(cfg?.tools as object),
      custom: custom.filter(
        (s) => s !== "create-app" && s !== "read-app-file" && s !== "publish-app" && s !== "schedule-task",
      ),
    },
  };
}

/** GET /runs?appId=|attachmentId=&key= — the resync read on app open. */
artifactAppAgentsRouter.get("/runs", guard({ who: ["user"], check: org.member }), async (req: Request, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const appId = typeof req.query["appId"] === "string" ? req.query["appId"] : null;
  const attachmentId = typeof req.query["attachmentId"] === "string" ? req.query["attachmentId"] : null;
  const key = typeof req.query["key"] === "string" ? req.query["key"] : null;
  if (!appId && !attachmentId) {
    res.status(400).json({ success: false, error: "appId or attachmentId is required" });
    return;
  }

  // An archived app is "not found" on every route, this one included.
  if (appId) {
    const app = await prisma.artifactApp.findUnique({ where: { id: appId }, select: { isArchived: true } });
    if (app?.isArchived) {
      res.status(404).json({ success: false, error: "App not found" });
      return;
    }
  }

  // Scoped by userId, so this needs no app-level ACL: a viewer can only ever see
  // their own runs, and two people using one published app never see each other's.
  const rows = await prisma.artifactAppAgentRun.findMany({
    where: {
      userId: requesterId,
      ...(appId ? { appId } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      ...(key ? { runKey: key } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  const runs = await hydrate(rows);
  res.json({ success: true, runs });
});

/** GET /runs/:id — one run, joined to its durable result. */
artifactAppAgentsRouter.get("/runs/:id", guard({ who: ["user"], params: { id: artifactApp.ownRun } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const row = await prisma.artifactAppAgentRun.findUnique({ where: { id: req.params.id } });
  if (!row || row.userId !== requesterId) {
    res.status(404).json({ success: false, error: "Run not found" });
    return;
  }

  const [run] = await hydrate([row]);
  res.json({ success: true, run });
});

/**
 * Join app-run rows to the durable answer.
 *
 * `AgentRun` is the source of truth for the result, status and tool calls; this
 * table only indexes them by app. Where the two disagree, `together` says which wins, and `settle`
 * frees a row whose run is lost, so an app reopened on one can start again.
 *
 * The answer and tool calls go as stored: markers the viewer's browser opens
 * (dashboard artifactAppAgentsService), with the citation tokens it checks the answer against.
 */
async function hydrate(rows: AppRunRow[]): Promise<unknown[]> {
  return (await settleAll(rows)).map(({ row, run, status, error }) => {
    const citationTokens = citationTokensOf(run?.metadata);
    return {
      id: row.id,
      sessionId: row.sessionId,
      conversationId: row.conversationId,
      agentSlug: row.agentSlug,
      runKey: row.runKey,
      // The stored prompt is a marker nothing here reads.
      prompt: hasAnyMarker(row.prompt) ? "" : row.prompt,
      status,
      output: run?.result ?? null,
      ...(citationTokens ? { citationTokens } : {}),
      error,
      toolInvocations: run?.toolInvocations ?? null,
      currentToolLabel: run?.currentToolLabel ?? null,
      completedAt: run?.completedAt ?? null,
      createdAt: row.createdAt,
    };
  });
}

/** POST /runs/:id/cancel — stop a run the caller started. */
artifactAppAgentsRouter.post("/runs/:id/cancel", guard({ who: ["user"], params: { id: artifactApp.ownRun } }), async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }

  const row = await prisma.artifactAppAgentRun.findUnique({ where: { id: req.params.id } });
  if (!row || row.userId !== requesterId) {
    res.status(404).json({ success: false, error: "Run not found" });
    return;
  }
  // Until claw accepted the run there is nothing to stop; a row "pending" for longer wasn't written then.
  if (!row.sessionId || (row.status === "pending" && Date.now() - row.createdAt.getTime() < STALE_DISPATCH_MS)) {
    res.status(409).json({ success: false, error: "This run has not started yet." });
    return;
  }

  // Ownership is checked above (row.userId === requesterId); cancel as the run's owner.
  const cancelled = await cancelRun(row.sessionId, row.userId).catch(() => null);

  const ok = cancelled?.status === 200;
  if (!ok) {
    res.status(502).json({ success: false, error: "Could not cancel the run." });
    return;
  }
  await prisma.artifactAppAgentRun
    .updateMany({ where: { id: row.id, status: { in: ACTIVE_STATUSES } }, data: { status: "cancelled" } })
    .catch(() => undefined);
  res.json({ success: true, status: "cancelled" });
});
