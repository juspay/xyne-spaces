/**
 * Control Center routes — agent-admin operator view of the admin's own org's agents and runs.
 *
 * Endpoints:
 *   GET  /metrics              — stat card counts (sessions, agents, approvals, tool calls)
 *   GET  /agents               — live agent activity feed
 *   GET  /failures             — failed runs with recovery context
 *   GET  /approvals            — approval queue (Redis-backed): an agent admin sees the org's, anyone else their own pending ones
 *   POST /approvals            — create an approval (S2S-gated, called by xyne-claw)
 *   POST /approvals/:id/approve
 *   POST /approvals/:id/reject
 *   POST /runs/:sessionId/retry   — return original run params for re-submission
 *   POST /runs/:sessionId/resolve — cancel a stuck/blocked run
 *   GET  /tasks/:sessionId/deep-link — resolve xyne-spaces URL for a run
 *   GET  /events              — SSE stream of live agent state changes
 *   GET  /twin-reply-metrics  — admin Digital-Twin reply-activity metrics (control-center-twin-metrics.ts)
 */

import EventEmitter from "events";
import { Router, type Request, type Response } from "express";
import { randomUUID } from "crypto";
import { asyncHandler, ok, badRequest } from "../lib/http.js";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { scanKeys } from "../lib/redis-scan.js";
import { isAgentAdmin, getRequesterId, getOrgId, requireRequester } from "../middleware/agent-acl.js";
import { getRequesterAliases } from "../middleware/pin-user-id-param.js";
import { isAgentOwnedRun } from "../lib/agent-owned-runs.js";
import { requireRuntime } from "../lib/service-assertion.js";
import { getAdminOrgScope, getOrgNameMap, withOrgLabel } from "../lib/admin-org-scope.js";
import { twinReplyMetricsRouter } from "./control-center-twin-metrics.js";
import { normalizeError } from "../mcp/adapters/fleet-stats.js";
import { guard } from "../acl/guard.js";
import { addGrant, isPerson, principalOf, runAs } from "../acl/principal.js";
import { orgRun, orgView } from "../acl/policies/agent-run.js";
import { member } from "../acl/policies/org.js";

import { createLogger } from "../logger.js";
const log = createLogger("control-center");

const router = Router();
const APPROVAL_PREFIX = "cc-approval:";
const APPROVAL_TTL_ACTIVE = 86400 * 7;   // 7 days for pending
const APPROVAL_TTL_RESOLVED = 3600;       // 1 hour for resolved (audit trail)

/* ─────────────────────────────────────────────────────────────────────
   SSE event bus
   Single Redis subscriber fans out to all connected admin clients via
   an in-memory EventEmitter so each connection doesn't need its own
   Redis subscription.
   ───────────────────────────────────────────────────────────────────── */

const ccBus = new EventEmitter();
ccBus.setMaxListeners(500);

let _subscriberReady = false;

async function ensureCCSubscriber(): Promise<void> {
  if (_subscriberReady) return;
  _subscriberReady = true;
  const sub = redisService.getConnection().duplicate();
  await sub.subscribe("cc:events");
  sub.on("message", (_ch: string, msg: string) => ccBus.emit("cc", msg));
}

/** org + sessionId → the run's org and person, for filtering events. Keyed by the asking admin's org: what
 *  one org's admin can't see must not answer for another's. */
const sessionRunCache = new Map<string, Promise<{ orgId: string; userId: string } | null>>();
const SESSION_ORG_CACHE_MAX = 10_000;

function runOfSession(orgId: string, sessionId: string): Promise<{ orgId: string; userId: string } | null> {
  const key = `${orgId}:${sessionId}`;
  const cached = sessionRunCache.get(key);
  if (cached) return cached;
  if (sessionRunCache.size >= SESSION_ORG_CACHE_MAX) {
    const oldest = sessionRunCache.keys().next().value;
    if (oldest !== undefined) sessionRunCache.delete(oldest);
  }
  const lookup = prisma.agentRun
    .findUnique({ where: { sessionId }, select: { orgId: true, userId: true } })
    .catch(() => null);
  sessionRunCache.set(key, lookup);
  // Cache only hits: a cc:events start signal can arrive before its run row is written.
  void lookup.then((run) => { if (!run) sessionRunCache.delete(key); });
  return lookup;
}

/** The org of the run, when the caller may see it. */
async function orgOfSession(sessionId: string): Promise<string | null> {
  return (await prisma.agentRun.findUnique({ where: { sessionId }, select: { orgId: true } }))?.orgId ?? null;
}

/* ─────────────────────────────────────────────────────────────────────
   Helpers
   ───────────────────────────────────────────────────────────────────── */

/** Run text (task, tool labels, error detail) is the run's own person's; everyone else gets metadata. */
function taskSnippet(run: { userId: string; task: string }, aliases: readonly string[]): string | null {
  if (!aliases.includes(run.userId)) return null;
  return run.task.length > 140 ? run.task.slice(0, 140) + "…" : run.task;
}

function minutesAgo(date: Date | string): number {
  return Math.floor((Date.now() - new Date(date).getTime()) / 60000);
}

/** Map AgentRun status + currentToolLabel to the 5-state UI enum. */
function toUIStatus(
  status: string,
  currentToolLabel: string | null | undefined,
): "running" | "waiting" | "blocked" | "completed" | "failed" {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "cancelled") return "failed";
  if (status === "running") {
    // If the agent is running but has been stuck on the same tool for >10 min
    // the frontend can derive "blocked" from the elapsed time. We surface
    // "waiting" when there's no active tool label (not yet started first tool).
    return currentToolLabel ? "running" : "waiting";
  }
  return "waiting";
}

/**
 * Derive initials from an agent display name.
 * "Claude PR Reviewer" → "CP"; "my-agent" → "MA"
 */
function toInitials(name: string): string {
  return name
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** Build a deterministic light background from a hex color string. */
function avatarPalette(color: string): { bg: string; text: string } {
  // color is the agent's stored hex (e.g. "#6366f1"). Use it directly for text;
  // lighten it by blending with white at 20% opacity for the background.
  return { bg: color + "33", text: color };
}

function buildDeepLink(
  conversationId: string | null | undefined,
  channelId: string | null | undefined,
  triggerSource: string,
): string | null {
  // Only "spaces"-triggered runs have channelId/conversationId that are valid
  // xyne-spaces identifiers. "chat"-triggered runs store claw-auth-internal IDs.
  if (triggerSource !== "spaces") return null;
  const spacesUrl = (CONFIG as any).spacesAppUrl ?? "";
  if (!spacesUrl) return null;
  if (channelId && conversationId) return `${spacesUrl}/chat/dir/${channelId}/${conversationId}`;
  if (channelId) return `${spacesUrl}/chat/dir/${channelId}`;
  return null;
}

/* ─────────────────────────────────────────────────────────────────────
   Approval helpers
   ───────────────────────────────────────────────────────────────────── */

interface ControlCenterApproval {
  id: string;
  agentSlug: string;
  agentName: string;
  orgId?: string;
  orgName?: string | null;
  sessionId: string;
  /** What the tool call would do; null for viewers other than the run's person on a person-owned run. */
  action: string | null;
  targetSystem: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  minutesAgo: number;
  resolvedAt?: string;
  resolvedBy?: string;
}

async function getAllApprovals(): Promise<ControlCenterApproval[]> {
  const redis = redisService.getConnection();
  const keys = await scanKeys(redis, `${APPROVAL_PREFIX}*`);
  if (keys.length === 0) return [];
  const values = await redis.mget(...keys);
  const approvals: ControlCenterApproval[] = [];
  for (const v of values) {
    if (!v) continue;
    try {
      const a = JSON.parse(v) as ControlCenterApproval;
      a.minutesAgo = minutesAgo(a.createdAt);
      approvals.push(a);
    } catch {}
  }
  return approvals.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

/**
 * Who may approve or reject a tool call: approving acts as the run's owner. The
 * person who owns the run may; an agent admin may only when the agent owns the
 * run (heartbeat / reflex, lib/agent-owned-runs.ts). A run with no row is
 * treated as a person's.
 */
async function canResolveApproval(req: Request, sessionId: string, orgId: string, admin: boolean): Promise<boolean> {
  const run = await prisma.agentRun.findUnique({
    where: { sessionId },
    select: { userId: true, triggerSource: true, orgId: true },
  });
  if (!run || run.orgId !== orgId) return false;
  if (run.userId && getRequesterAliases(req).includes(run.userId)) return true;
  return isAgentOwnedRun(run.triggerSource) && admin;
}

async function resolveApproval(
  req: Request,
  id: string,
  resolution: "approved" | "rejected",
  resolvedBy: string,
): Promise<void> {
  const orgId = getOrgId(req);
  const redis = redisService.getConnection();
  const raw = await redis.get(`${APPROVAL_PREFIX}${id}`);
  if (!raw) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
  const approval = JSON.parse(raw) as ControlCenterApproval;
  if (!orgId) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
  // An agent admin may look at the org's run, to see whose it is.
  const requesterId = getRequesterId(req);
  const admin = !!requesterId && (await isAgentAdmin(requesterId, orgId));
  if (admin) addGrant("AgentRun", { sessionId: approval.sessionId, orgId }, { read: true });
  // Another org's approval is "not found"; an approval without orgId takes its run's org.
  const approvalOrgId = approval.orgId ?? (await orgOfSession(approval.sessionId));
  if (approvalOrgId !== orgId) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
  if (!(await canResolveApproval(req, approval.sessionId, orgId, admin))) {
    throw Object.assign(new Error("FORBIDDEN"), { code: "FORBIDDEN" });
  }
  if (approval.status !== "pending") {
    throw Object.assign(new Error("ALREADY_RESOLVED"), { code: "ALREADY_RESOLVED" });
  }
  approval.status = resolution;
  approval.resolvedAt = new Date().toISOString();
  approval.resolvedBy = resolvedBy;
  await redis.set(
    `${APPROVAL_PREFIX}${id}`,
    JSON.stringify(approval),
    "EX",
    APPROVAL_TTL_RESOLVED,
  );
}

/* ─────────────────────────────────────────────────────────────────────
   GET /metrics
   ───────────────────────────────────────────────────────────────────── */

router.get("/metrics", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/control-center/metrics");
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [activeSessions, todayRuns, approvals] = await Promise.all([
    prisma.agentRun.count({ where: { status: "running", ...(scope.orgId ? { orgId: scope.orgId } : {}) } }),
    prisma.agentRun.findMany({
      where: { startedAt: { gte: todayStart }, ...(scope.orgId ? { orgId: scope.orgId } : {}) },
      select: { toolInvocations: true, agentSlug: true, status: true },
    }),
    getAllApprovals(),
  ]);

  const runningAgents = new Set(
    todayRuns.filter((r) => r.status === "running").map((r) => r.agentSlug),
  ).size;

  let toolCallsToday = 0;
  for (const run of todayRuns) {
    if (Array.isArray(run.toolInvocations)) {
      toolCallsToday += run.toolInvocations.length;
    }
  }

  const pendingApprovals = approvals.filter((a) =>
    a.status === "pending" && (scope.allOrgs || !scope.orgId || a.orgId === scope.orgId),
  ).length;

  ok(res, {
    activeSessions,
    runningAgents,
    pendingApprovals,
    toolCallsToday,
  });
}));

/* ─────────────────────────────────────────────────────────────────────
   GET /agents — live activity feed
   ───────────────────────────────────────────────────────────────────── */

router.get("/agents", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/control-center/agents");
  const limit = Math.min(parseInt((req.query["limit"] as string) || "50", 10), 200);
  const statusFilter =
    typeof req.query["status"] === "string" ? req.query["status"] : undefined;

  const runs = await prisma.agentRun.findMany({
    where: {
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(scope.orgId ? { orgId: scope.orgId } : {}),
    },
    orderBy: { startedAt: "desc" },
    take: limit,
  });

  if (runs.length === 0) {
    ok(res, []);
    return;
  }

  const slugs = [...new Set(runs.map((r) => r.agentSlug))];
  const agentMeta = await prisma.agent.findMany({
    where: { slug: { in: slugs }, ...(scope.orgId ? { orgId: scope.orgId } : {}) },
    select: { slug: true, name: true, color: true },
  });
  const metaBySlug = new Map(agentMeta.map((a) => [a.slug, a]));
  const orgNames = scope.allOrgs ? await getOrgNameMap(runs.map((r) => r.orgId)) : new Map();
  const aliases = getRequesterAliases(req);

  const feed = runs.map((run) => {
    const meta = metaBySlug.get(run.agentSlug);
    const name = meta?.name ?? run.agentSlug;
    const palette = avatarPalette(meta?.color ?? "#6366f1");
    const own = aliases.includes(run.userId);
    const invocations = Array.isArray(run.toolInvocations)
      ? (run.toolInvocations as Array<Record<string, unknown>>)
      : [];
    // The live label can quote tool arguments, so others get the tool name only.
    const lastTool =
      (own ? run.currentToolLabel : null) ??
      (invocations.length > 0
        ? String(invocations[invocations.length - 1]?.["toolName"] ?? "")
        : run.toolsUsed.at(-1) ?? "");

    return {
      id: run.id,
      sessionId: run.sessionId,
      name,
      initials: toInitials(name),
      avatarBg: palette.bg,
      avatarText: palette.text,
      agentSlug: run.agentSlug,
      task: taskSnippet(run, aliases),
      status: toUIStatus(run.status, run.currentToolLabel),
      integration: lastTool,
      startedAt: run.startedAt,
      minutesAgo: minutesAgo(run.startedAt),
      error: run.error ? (own ? run.error : normalizeError(run.error)) : undefined,
      ...(scope.allOrgs ? withOrgLabel({ orgId: run.orgId }, orgNames) : {}),
      toolsUsed: run.toolsUsed,
      progress:
        run.status === "completed" ? 100 : run.status === "running" ? undefined : undefined,
      deepLink: buildDeepLink(run.conversationId, run.channelId, run.triggerSource),
    };
  });

  ok(res, feed);
}));

/* ─────────────────────────────────────────────────────────────────────
   GET /failures
   ───────────────────────────────────────────────────────────────────── */

router.get("/failures", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/control-center/failures");
  const limit = Math.min(parseInt((req.query["limit"] as string) || "20", 10), 100);

  const runs = await prisma.agentRun.findMany({
    where: { status: "failed", ...(scope.orgId ? { orgId: scope.orgId } : {}) },
    orderBy: { startedAt: "desc" },
    take: limit,
  });

  if (runs.length === 0) {
    ok(res, []);
    return;
  }

  const slugs = [...new Set(runs.map((r) => r.agentSlug))];
  const agentMeta = await prisma.agent.findMany({
    where: { slug: { in: slugs }, ...(scope.orgId ? { orgId: scope.orgId } : {}) },
    select: { slug: true, name: true },
  });
  const metaBySlug = new Map(agentMeta.map((a) => [a.slug, a]));
  const orgNames = scope.allOrgs ? await getOrgNameMap(runs.map((r) => r.orgId)) : new Map();
  const aliases = getRequesterAliases(req);

  const failures = runs.map((run) => ({
    sessionId: run.sessionId,
    agentSlug: run.agentSlug,
    ...(scope.allOrgs ? withOrgLabel({ orgId: run.orgId }, orgNames) : {}),
    agentName: metaBySlug.get(run.agentSlug)?.name ?? run.agentSlug,
    task: taskSnippet(run, aliases),
    error: {
      message: run.error ? (aliases.includes(run.userId) ? run.error : normalizeError(run.error)) : "Unknown error",
      recoveryActions: ["retry"] as string[],
    },
    failedAt: run.completedAt ?? run.startedAt,
    deepLink: buildDeepLink(run.conversationId, run.channelId, run.triggerSource),
  }));

  ok(res, failures);
}));

/* ─────────────────────────────────────────────────────────────────────
   GET /approvals
   ───────────────────────────────────────────────────────────────────── */

// No admin gate: the run's person resolves their own approvals, so they must be able to list them.
// An agent admin sees the session org's queue; the action text of a person-owned run that is not
// theirs is withheld (it quotes the tool's arguments). Anyone else sees their own pending ones only.
router.get("/approvals", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  requireRequester(req);
  const orgId = getOrgId(req);
  if (!orgId) {
    ok(res, []);
    return;
  }
  // An agent admin reads the org's runs to list the queue; anyone else only their own.
  const admin = await orgView(principalOf(req)!);
  const aliases = getRequesterAliases(req);
  const all = await getAllApprovals();
  const runs = all.length === 0
    ? []
    : await prisma.agentRun.findMany({
        where: { sessionId: { in: [...new Set(all.map((a) => a.sessionId))] } },
        select: { sessionId: true, userId: true, triggerSource: true, orgId: true },
      });
  const runBySession = new Map(runs.map((r) => [r.sessionId, r]));
  const rows: ControlCenterApproval[] = [];
  for (const a of all) {
    const run = runBySession.get(a.sessionId);
    // An approval without orgId takes its run's org; another org's is not listed.
    if ((a.orgId ?? run?.orgId) !== orgId) continue;
    const own = !!run && aliases.includes(run.userId);
    if (own) {
      if (admin || a.status === "pending") rows.push(a);
    } else if (admin) {
      rows.push(run && isAgentOwnedRun(run.triggerSource) ? a : { ...a, action: null });
    }
  }
  ok(res, rows);
}));

/* ─────────────────────────────────────────────────────────────────────
   POST /approvals — agents write approval requests here (internal/S2S)
   ───────────────────────────────────────────────────────────────────── */

router.post("/approvals", requireRuntime, guard({ who: ["service:xyne-claw"] }), asyncHandler(async (req: Request, res: Response) => {
  const { agentSlug, agentName, sessionId, action, targetSystem } = req.body as {
    agentSlug?: string;
    agentName?: string;
    orgId?: string;
    sessionId?: string;
    action?: string;
    targetSystem?: string;
  };

  if (!agentSlug || !sessionId || !action) {
    throw badRequest("agentSlug, sessionId, and action are required");
  }

  const id = randomUUID();
  const now = new Date().toISOString();
  const approval: ControlCenterApproval = {
    id,
    agentSlug,
    agentName: agentName ?? agentSlug,
    ...(typeof req.body?.orgId === "string" && req.body.orgId.trim() ? { orgId: req.body.orgId.trim() } : {}),
    sessionId,
    action,
    targetSystem: targetSystem ?? "",
    status: "pending",
    createdAt: now,
    minutesAgo: 0,
  };

  const redis = redisService.getConnection();
  await redis.set(
    `${APPROVAL_PREFIX}${id}`,
    JSON.stringify(approval),
    "EX",
    APPROVAL_TTL_ACTIVE,
  );

  res.status(201);
  ok(res, { id });
}));

/* ─────────────────────────────────────────────────────────────────────
   POST /approvals/:id/approve
   POST /approvals/:id/reject
   ───────────────────────────────────────────────────────────────────── */

router.post(
  "/approvals/:id/approve",
  guard({ who: ["user"], check: member }),
  async (req: Request<{ id: string }>, res: Response) => {
    try {
      const userId = getRequesterId(req);
      if (!userId) {
        res.status(401).json({ success: false, error: "x-user-id header is required" });
        return;
      }
      await resolveApproval(req, req.params.id, "approved", userId);
      res.json({ success: true });
    } catch (err: any) {
      if (err?.code === "NOT_FOUND") {
        res.status(404).json({ success: false, error: "Approval not found or expired" });
        return;
      }
      if (err?.code === "FORBIDDEN") {
        res.status(403).json({ success: false, error: "Only the run's owner, or an agent admin for a run the agent owns, can resolve this approval" });
        return;
      }
      if (err?.code === "ALREADY_RESOLVED") {
        res.status(409).json({ success: false, error: "Approval already resolved" });
        return;
      }
      log.error("[control-center] approve error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

router.post(
  "/approvals/:id/reject",
  guard({ who: ["user"], check: member }),
  async (req: Request<{ id: string }>, res: Response) => {
    try {
      const userId = getRequesterId(req);
      if (!userId) {
        res.status(401).json({ success: false, error: "x-user-id header is required" });
        return;
      }
      await resolveApproval(req, req.params.id, "rejected", userId);
      res.json({ success: true });
    } catch (err: any) {
      if (err?.code === "NOT_FOUND") {
        res.status(404).json({ success: false, error: "Approval not found or expired" });
        return;
      }
      if (err?.code === "FORBIDDEN") {
        res.status(403).json({ success: false, error: "Only the run's owner, or an agent admin for a run the agent owns, can resolve this approval" });
        return;
      }
      if (err?.code === "ALREADY_RESOLVED") {
        res.status(409).json({ success: false, error: "Approval already resolved" });
        return;
      }
      log.error("[control-center] reject error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

/* ─────────────────────────────────────────────────────────────────────
   POST /runs/:sessionId/retry
   Returns the original run parameters so the caller can re-submit via
   the normal /run endpoint. Does not auto-resubmit — the operator
   decides whether to trigger a new run.
   ───────────────────────────────────────────────────────────────────── */

router.post(
  "/runs/:sessionId/retry",
  guard({ who: ["user"], params: { sessionId: orgRun } }),
  async (req: Request<{ sessionId: string }>, res: Response) => {
    try {
      const scope = getAdminOrgScope(req, "/control-center/runs/:sessionId/retry");
      const run = await prisma.agentRun.findUnique({
        where: { sessionId: req.params.sessionId },
        select: {
          orgId: true,
          userId: true,
          agentSlug: true,
          task: true,
          conversationId: true,
          channelId: true,
          triggerSource: true,
          status: true,
        },
      });

      if (!run) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }
      if (!scope.allOrgs && scope.orgId && run.orgId !== scope.orgId) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }
      if (run.status !== "failed" && run.status !== "cancelled") {
        res
          .status(400)
          .json({ success: false, error: "Only failed or cancelled runs can be retried" });
        return;
      }

      res.json({
        success: true,
        data: {
          agentSlug: run.agentSlug,
          // The task is the run's person's: an admin retrying someone else's run gets the params without it.
          task: getRequesterAliases(req).includes(run.userId) ? run.task : null,
          conversationId: run.conversationId,
          channelId: run.channelId,
          triggerSource: run.triggerSource,
        },
      });
    } catch (err) {
      log.error("[control-center] retry error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

/* ─────────────────────────────────────────────────────────────────────
   POST /runs/:sessionId/resolve — cancel a stuck/blocked run in the DB.
   Note: this updates the DB record. Killing the live agent process is a
   separate infrastructure concern handled by the session eviction queue.
   ───────────────────────────────────────────────────────────────────── */

router.post(
  "/runs/:sessionId/resolve",
  guard({ who: ["user"], params: { sessionId: orgRun } }),
  async (req: Request<{ sessionId: string }>, res: Response) => {
    try {
      const scope = getAdminOrgScope(req, "/control-center/runs/:sessionId/resolve");
      const run = await prisma.agentRun.findUnique({
        where: { sessionId: req.params.sessionId },
        select: { status: true, orgId: true },
      });

      if (!run) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }
      if (!scope.allOrgs && scope.orgId && run.orgId !== scope.orgId) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }
      if (run.status !== "running") {
        res
          .status(400)
          .json({ success: false, error: "Only running (blocked/waiting) runs can be resolved" });
        return;
      }

      await prisma.agentRun.updateMany({
        where: { sessionId: req.params.sessionId },
        data: { status: "cancelled", completedAt: new Date(), currentToolLabel: null },
      });

      res.json({ success: true });
    } catch (err) {
      log.error("[control-center] resolve error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

/* ─────────────────────────────────────────────────────────────────────
   GET /tasks/:sessionId/deep-link
   ───────────────────────────────────────────────────────────────────── */

router.get(
  "/tasks/:sessionId/deep-link",
  guard({ who: ["user"], params: { sessionId: orgRun } }),
  async (req: Request<{ sessionId: string }>, res: Response) => {
    try {
      const scope = getAdminOrgScope(req, "/control-center/tasks/:sessionId/deep-link");
      const run = await prisma.agentRun.findUnique({
        where: { sessionId: req.params.sessionId },
        select: { conversationId: true, channelId: true, triggerSource: true, orgId: true },
      });

      if (!run) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }
      if (!scope.allOrgs && scope.orgId && run.orgId !== scope.orgId) {
        res.status(404).json({ success: false, error: "Run not found" });
        return;
      }

      const url = buildDeepLink(run.conversationId, run.channelId, run.triggerSource);
      res.json({
        success: true,
        data: {
          url,
          spaceId: url ? "xyne-spaces" : null,
          sessionId: req.params.sessionId,
        },
      });
    } catch (err) {
      log.error("[control-center] deep-link error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

/* ─────────────────────────────────────────────────────────────────────
   GET /events — SSE stream of live agent state changes
   Publishes are fired by agent-chat.ts on every tool progress event,
   run start, and run completion. Clients re-fetch /agents on receipt
   to get the authoritative DB snapshot.
   ───────────────────────────────────────────────────────────────────── */

router.get("/events", guard({ who: ["user"], check: orgView }), async (req: Request, res: Response) => {
  await ensureCCSubscriber();

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  // Keepalive ping every 25s to prevent proxy/load-balancer timeouts.
  const keepalive = setInterval(() => res.write(":ping\n\n"), 25_000);
  // Events name a sessionId only; forward the ones whose run is in the admin's org. A tool label
  // can quote the tool's arguments, so it goes only to the run's own person (as in GET /agents).
  const orgId = getOrgId(req);
  const p = principalOf(req)!;
  const ids = isPerson(p) ? p.ids : [];
  const listener = (msg: string) => {
    let event: Record<string, unknown>;
    try { event = JSON.parse(msg) as Record<string, unknown>; } catch { return; }
    const sessionId = event["sessionId"];
    if (typeof sessionId !== "string" || !orgId) return;
    // The bus delivers outside this request: look the run up as the admin, with the org's runs open.
    void runAs(p, () => {
      addGrant("AgentRun", { orgId }, { read: true });
      return runOfSession(orgId, sessionId);
    }).then((run) => {
      if (run?.orgId !== orgId || res.writableEnded) return;
      if ("toolLabel" in event && !ids.includes(run.userId)) {
        const { toolLabel: _withheld, ...rest } = event;
        res.write(`data: ${JSON.stringify(rest)}\n\n`);
        return;
      }
      res.write(`data: ${msg}\n\n`);
    });
  };
  ccBus.on("cc", listener);

  req.on("close", () => {
    clearInterval(keepalive);
    ccBus.off("cc", listener);
  });
});

router.use(twinReplyMetricsRouter);

export { router as controlCenterRouter };
