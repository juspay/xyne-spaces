import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import { agentRunRepository, agentRepository } from "../repositories/index.js";
import { getRequesterId, getOrgId, getAgentEditAccess, isAgentAdmin, requireRequester } from "../middleware/agent-acl.js";
import { getRequesterAliases, matchesAuthenticatedUserId } from "../middleware/pin-user-id-param.js";
import { userIdAliasesFor } from "../lib/users-jit.js";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import { requireAgentRun } from "../middleware/require-auth.js";
import { renderClaudeCodeJsonl, renderMarkdown, renderClaudeProjectZip, type SessionExportRun } from "../lib/session-export.js";
import { prisma } from "../db.js";
import { spacesAppFetch } from "../lib/spaces-api.js";
import { getDmChannelForUserAndAgent } from "../lib/spaces-db.js";
import { gcsService } from "../services/storageService.js";
import { withoutRunText } from "../lib/metric-sessions.js";
import { asyncHandler, ok, badRequest, forbidden, notFound } from "../lib/http.js";

import { createLogger } from "../logger.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";
import { guard } from "../acl/guard.js";
import { addGrant, principalOf, type Principal } from "../acl/principal.js";
import { edit, see } from "../acl/policies/agent.js";
import { agentView, orgView, own } from "../acl/policies/agent-run.js";
import { read } from "../acl/policies/conversation.js";
import { channel } from "../acl/policies/spaces-target.js";
const log = createLogger("runs");

const router = Router();
/** Routes a running agent calls for its user; mounted under /internal/runs. */
const internalRouter = Router();

function truncateForShare(value: string, maxChars: number, note: string): string {
  return value.length <= maxChars ? value : `${value.slice(0, maxChars)}\n\n_${note}_`;
}

function quoteMarkdown(value: string): string {
  return value.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
}

/**
 * Run text is the run's own person's: other users' rows in a listing keep metadata only. An
 * agent-owned run's person is "agent", shared by every agent, so its text is also only its own agent's.
 */
export function ownTextOnly<T extends { userId: string; agentSlug?: string }>(rows: T[], aliases: readonly string[], ownAgent?: string): T[] {
  return rows.map((r) => (aliases.includes(r.userId) && (ownAgent === undefined || r.agentSlug === ownAgent) ? r : withoutRunText(r)));
}

/** The agent an agent-owned run acts for ("" when its token names none); undefined for a person's run. */
export function agentOwnedRunAgent(p: Principal | undefined): string | undefined {
  return p?.kind === "run" && p.userId === AGENT_RUN_USER ? (p.agentSlug ?? "") : undefined;
}

/** A session export: the agent's own config (prompt, skills) goes only to those who may edit it. */
async function exportAgent(p: Principal, slug: string, req: { query: Record<string, unknown> }): Promise<boolean> {
  return req.query["format"] === "claude-project" ? edit(p, slug) : see(p, slug);
}

// GET /runs — list runs for the requesting user
router.get("/", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const conversationId = typeof req.query["conversationId"] === "string" ? req.query["conversationId"] : undefined;
  const agentSlug = typeof req.query["agentSlug"] === "string" ? req.query["agentSlug"] : undefined;
  const limit = typeof req.query["limit"] === "string" ? Math.min(parseInt(req.query["limit"], 10) || 50, 200) : 50;

  // "All Runs": every user's runs of a single agent, ACL-filtered
  // (your own always; other users' only when usedUserToken=false). Requires
  // an agentSlug (scoped to one agent) and agent admin of its org or contributor access.
  const scopeAll = req.query["scope"] === "all";
  if (scopeAll) {
    if (!agentSlug) throw badRequest("agentSlug is required for scope=all");
    const orgId = getOrgId(req);
    if (!orgId) {
      log.warn(`[runs/all] orgId is required userId=${userId} agentSlug=${agentSlug}`);
      throw badRequest("orgId is required");
    }
    // The owner, a contributor or an agent admin: the agent's runs in the org open for the request.
    if (!(await agentView(principalOf(req)!, agentSlug))) {
      log.warn(`[runs/all] denied userId=${userId} agentSlug=${agentSlug} orgId=${orgId}`);
      throw notFound("Agent not found");
    }
    const aliases = getRequesterAliases(req);
    const allRuns = await agentRunRepository.listAllForAgent(agentSlug, orgId, aliases, {
      ...(status ? { status } : {}),
      ...(conversationId ? { conversationId } : {}),
      limit,
    });
    ok(res, ownTextOnly(allRuns, aliases));
    return;
  }

  // Rows may be keyed by either verified id form of this caller (canonical
  // Claw id or the workspace's raw Spaces id) — match both.
  const runs = await agentRunRepository.listByUser(getRequesterAliases(req), {
    ...(status ? { status } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(agentSlug ? { agentSlug } : {}),
    limit,
  });
  ok(res, runs);
}));

// GET /runs/light — minimal-payload variant for the v3 home page.
//
// Returns ONLY sessionId/agentSlug/status/triggerSource/startedAt/completedAt
// per row. Skips the heavy fields (toolInvocations, task, result) that
// dominate the response size for full listRuns. Use this for the home page
// chart + sessions tile; full listRuns is still the right call for the
// Control Center (which actually renders tool invocations).
//
// Query params:
//   - sinceDays: number 1-90, defaults 7 — filters by startedAt >= now - days
//   - limit: number 1-500, defaults 500 — defensive ceiling
//   - status / agentSlug — optional pass-through filters
//
// Must be declared BEFORE /:sessionId so the literal path takes precedence.
router.get("/light", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  requireRequester(req);
  const sinceDaysRaw = typeof req.query["sinceDays"] === "string" ? parseInt(req.query["sinceDays"], 10) : NaN;
  const sinceDays = Number.isFinite(sinceDaysRaw) ? Math.min(Math.max(sinceDaysRaw, 1), 90) : 7;
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
  const limit = typeof req.query["limit"] === "string"
    ? Math.min(Math.max(parseInt(req.query["limit"], 10) || 500, 1), 500)
    : 500;
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const agentSlug = typeof req.query["agentSlug"] === "string" ? req.query["agentSlug"] : undefined;
  const conversationId = typeof req.query["conversationId"] === "string" ? req.query["conversationId"] : undefined;
  const runs = await agentRunRepository.listByUserLight(getRequesterAliases(req), {
    since,
    limit,
    ...(status ? { status } : {}),
    ...(agentSlug ? { agentSlug } : {}),
    ...(conversationId ? { conversationId } : {}),
  });
  ok(res, runs);
}));

// GET /runs/search — content search over the requester's OWN runs.
//
// Case-insensitive substring match on the task text ("find the session where
// I asked the architect to create memory" → one call instead of paging
// /runs/light and grepping spill files). Scoped hard to the authenticated
// user — searching other users' runs is deliberately not offered here.
//
// Query params:
//   - q: required search text (min 2 chars)
//   - agentSlug: optional agent filter
//   - limit: 1-50, defaults 20
//
// Each row is the light projection plus a `snippet`: ±120 chars of task text
// around the first match, so the client can show WHY it matched without
// shipping multi-KB task bodies.
//
// Must be declared BEFORE /:sessionId so the literal path takes precedence.
router.get("/search", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  requireRequester(req);
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  if (q.length < 2) throw badRequest("q (min 2 chars) is required");
  const agentSlug = typeof req.query["agentSlug"] === "string" ? req.query["agentSlug"] : undefined;
  const limit = typeof req.query["limit"] === "string"
    ? Math.min(Math.max(parseInt(req.query["limit"], 10) || 20, 1), 50)
    : 20;
  const rows = await agentRunRepository.searchByUser(getRequesterAliases(req), q, {
    ...(agentSlug ? { agentSlug } : {}),
    limit,
  });
  const data = rows.map(({ task, ...rest }) => {
    const at = task.toLowerCase().indexOf(q.toLowerCase());
    const start = Math.max(0, at - 120);
    const end = Math.min(task.length, at + q.length + 120);
    return {
      ...rest,
      snippet: `${start > 0 ? "…" : ""}${task.slice(start, end)}${end < task.length ? "…" : ""}`,
    };
  });
  ok(res, data);
}));

const RUN_PAGED_DAY_MS = 24 * 60 * 60 * 1000;
const RUN_PAGED_STATUSES = ["running", "completed", "failed", "cancelled"];

/** Read a query param that must be a single string, treating "" as absent.
 *
 *  Express parses a REPEATED param (`?from=a&from=b`) into an ARRAY, and every
 *  `typeof x === "string"` guard silently reads that as "not provided". For
 *  `from`/`to` that lands on the 30-day default, so `?from=X&from=Y` returns
 *  THIRTY DAYS of runs under a 200 — more than was asked for, which is the
 *  dangerous direction and the exact widening parseRunWindowParam exists to
 *  stop. For `status` it drops the filter; for `agentSlug` it flips an R2
 *  single-agent request into the R3 cross-agent branch. Reject, never coerce. */
function singleStringParam(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw badRequest(`${name} must be a single value`);
  return raw === "" ? undefined : raw;
}

/** Parse a `from` / `to` query param as an ISO datetime. Rejects rather than
 *  coerces: a typo'd date silently falling back to "last 30 days" hands the
 *  caller a window they did not ask for and calls it their answer. */
function parseRunWindowParam(raw: unknown, fallbackMs: number, name: string): Date {
  const value = singleStringParam(raw, name);
  if (value === undefined) return new Date(fallbackMs);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw badRequest(`${name} must be an ISO datetime`);
  return new Date(ms);
}

// GET /runs/paged — offset-paged, ACL-filtered run listing that also returns a
// total (and optional facet counts) so the UI can render "1–50 of 1,284" plus
// Previous/Next instead of a silently-capped list.
//
// One endpoint, two surfaces: the agent Activity tab (scope=all + agentSlug)
// and the admin cross-agent Runs page (scope=all, no agentSlug), plus any
// user's own history (scope=own, the default). Purely ADDITIVE — GET /runs,
// /runs/light and /runs/search keep their existing shapes, so ChatPageV3's
// listRuns is unaffected.
//
// Response is FLAT: ok(res, rows, extra) puts `total`/`limit`/`offset` as
// SIBLINGS of `data`, the envelope the v3 client already parses for the admin
// audit-log listing.
//
// orgScope=all is deliberately NOT supported. An all-orgs listing ordered by
// startedAt desc has no leading equality to anchor on (there is no bare
// startedAt index), so it would seq-scan agent_runs. The org is always the
// requester's server-derived org.
//
// The router mount supplies only requireAuth — no admin gate. So nothing is
// assumed from the mount: each elevation below is re-checked here.
//
// Must be declared BEFORE /:sessionId, or Express matches "paged" as a
// sessionId and this route becomes unreachable.
router.get("/paged", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = requireRequester(req);

  const scopeRaw = singleStringParam(req.query["scope"], "scope") ?? "own";
  if (scopeRaw !== "own" && scopeRaw !== "all") throw badRequest("scope must be own or all");
  const scope: "own" | "all" = scopeRaw;

  // Absent agentSlug means a CROSS-AGENT listing, which is a different (and
  // more privileged) query shape — not "no filter applied".
  const agentSlug = singleStringParam(req.query["agentSlug"], "agentSlug");

  const userIdFilter = singleStringParam(req.query["userId"], "userId");
  // Reject, never silently ignore. Honouring `userId` under scope=own would
  // turn an endpoint with no elevation check into "any runs:read token reads
  // any user's runs"; ignoring it would answer a question nobody asked while
  // looking like it answered theirs.
  if (userIdFilter && scope !== "all") throw badRequest("userId filter requires scope=all");

  const status = singleStringParam(req.query["status"], "status");
  if (status && !RUN_PAGED_STATUSES.includes(status)) {
    throw badRequest(`status must be one of ${RUN_PAGED_STATUSES.join(", ")}`);
  }

  // A session id is an exact handle on ONE run, so searching by it is a server
  // lookup rather than a filter over whatever page the client happens to hold —
  // `sessionId` is @unique, so this is a single index probe. Prefix (not exact)
  // so a user pasting the short id the UI shows still lands on the run.
  const sessionIdPrefix = singleStringParam(req.query["sessionId"], "sessionId");
  if (sessionIdPrefix !== undefined && sessionIdPrefix.length < 4) {
    throw badRequest("sessionId must be at least 4 characters");
  }

  const now = Date.now();
  const from = parseRunWindowParam(req.query["from"], now - 30 * RUN_PAGED_DAY_MS, "from");
  const to = parseRunWindowParam(req.query["to"], now, "to");
  if (to.getTime() <= from.getTime()) throw badRequest("to must be after from");
  // The window cap is what bounds both the index range scan and the sibling
  // COUNT(*); without it an unbounded `total` walks the whole table.
  if (to.getTime() - from.getTime() > 366 * RUN_PAGED_DAY_MS) throw badRequest("date range may not exceed 366 days");

  // Clamp in /runs/light's form, NOT /runs' Math.min(parseInt || 50, 200):
  // that one lets limit=-5 through as a negative Prisma `take`, which does not
  // error — it silently returns the OLDEST rows.
  const limit = typeof req.query["limit"] === "string"
    ? Math.min(Math.max(parseInt(req.query["limit"], 10) || 50, 1), 100)
    : 50;
  const offset = typeof req.query["offset"] === "string" ? Math.max(parseInt(req.query["offset"], 10) || 0, 0) : 0;
  // Hard ceiling rather than a clamp: paging past 10k rows means the caller
  // wants a query, not a scroll, and deep OFFSET is where index-ordered paging
  // stops being cheap.
  if (offset > 10000) throw badRequest("offset may not exceed 10000");
  const wantFacets = req.query["facets"] === "1";

  // R1 (scope=own) needs nothing further — the repository hard-scopes the
  // where clause to requesterId and adds no orgId predicate, matching
  // listByUser / listByUserLight / searchByUser.
  let orgId: string | undefined;
  // Hoisted out of the R2 branch because listPagedFacets needs it: only an
  // admin's grant spans every agent, so only an admin may have `agentSlug`
  // dropped from the facet where clause (see the comment there).
  let admin = false;
  if (scope === "all" && agentSlug) {
    // R2 — single-agent "All Runs": the same gate as GET /runs?scope=all.
    const headerOrgId = getOrgId(req);
    if (!headerOrgId) {
      log.warn(`[runs/paged] orgId is required userId=${requesterId} agentSlug=${agentSlug}`);
      throw badRequest("orgId is required");
    }
    const access = await getAgentEditAccess(requesterId, agentSlug, headerOrgId);
    if (!access) {
      // 404, not an empty list: a silent empty result turns a slug typo into a
      // shrug and lets an attacker probe other orgs' slugs for free.
      log.warn(`[runs/paged] agent org-scoped miss userId=${requesterId} agentSlug=${agentSlug} orgId=${headerOrgId}`);
      throw notFound("Agent not found");
    }
    admin = await isAgentAdmin(requesterId, access.agent.orgId);
    if (!admin && !access.canEdit) {
      log.warn(`[runs/paged] denied userId=${requesterId} agentSlug=${agentSlug} orgId=${headerOrgId}`);
      throw forbidden("Only admins, the owner, or contributors can view all runs for this agent");
    }
    // Query with the AGENT's org, not the header's — an agent resolved in one
    // org listed against another org's runs is a cross-tenant leak.
    orgId = access.agent.orgId;
    await agentView(principalOf(req)!, agentSlug);
  } else if (scope === "all") {
    // R3 — cross-agent, all-user listing: agent admin of the session org only (and
    // only that org's runs, below). There is no agent to derive contributor
    // access from, so admin is the only door.
    if (!(await orgView(principalOf(req)!))) throw forbidden("Agent admin required for cross-agent all-user runs");
    admin = true;
    // getOrgId reads x-org-id, which requireAuth strips from the client and
    // re-stamps from user.orgId — trustworthy, but best-effort, and it can
    // legitimately be undefined. FAIL CLOSED: there is no "then omit the orgId
    // predicate" fallback, because omitting it returns EVERY organisation's
    // runs (task text + conversationIds) to one org's admin.
    const headerOrgId = getOrgId(req);
    if (!headerOrgId) {
      log.warn(`[runs/paged] orgId is required for cross-agent listing userId=${requesterId}`);
      throw badRequest("orgId is required");
    }
    orgId = headerOrgId;
  }

  // R4 (the usedUserToken OR on both scope=all branches) and R5 (facets carry
  // the same ACL) live in the repository's shared buildRunListWhere, so the two
  // queries below cannot disagree about who may see what.
  const filter = {
    requesterIds: getRequesterAliases(req),
    scope,
    ...(orgId ? { orgId } : {}),
    ...(agentSlug ? { agentSlug } : {}),
    // The admin's target-user filter must match rows keyed by ANY of that
    // user's id forms (canonical + raw workspace aliases), not just the form
    // the admin typed.
    ...(userIdFilter ? { userIds: await userIdAliasesFor(userIdFilter) } : {}),
    ...(status ? { status } : {}),
    ...(sessionIdPrefix ? { sessionIdPrefix } : {}),
    ...(admin ? { admin: true } : {}),
    from,
    to,
  };
  const [page, facets] = await Promise.all([
    agentRunRepository.listPaged(filter, { limit, offset }),
    wantFacets ? agentRunRepository.listPagedFacets(filter) : Promise.resolve(null),
  ]);
  ok(res, ownTextOnly(page.rows, filter.requesterIds), { total: page.total, limit, offset, ...(facets ? { facets } : {}) });
}));

// GET /internal/runs/by-agent/:slug — cross-user run history for one agent.
//
// Powers the `get-agent-runs` system tool, so only a running agent may call it
// (runtime assertion + run token, requireAgentRun). The agent is looked up in
// the run's user's org. Any agent in that org may ask about any other agent's
// run history, by design (stats are openly inspectable).
//
// Query params:
//   - sinceDays: 1-365, defaults 30
//   - limit: 1-200, defaults 50
//   - status: optional filter (running / completed / failed / cancelled)
internalRouter.get("/by-agent/:slug", requireAgentRun, guard({ who: ["run"], params: { slug: see } }), async (req: Request<{ slug: string }>, res: Response) => {
  try {
    const slug = req.params.slug;
    if (!slug || typeof slug !== "string") {
      res.status(400).json({ success: false, error: "slug is required" });
      return;
    }
    const sinceDaysRaw = typeof req.query["sinceDays"] === "string" ? parseInt(req.query["sinceDays"], 10) : NaN;
    const sinceDays = Number.isFinite(sinceDaysRaw) ? Math.min(Math.max(sinceDaysRaw, 1), 365) : 30;
    const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
    const limit = typeof req.query["limit"] === "string"
      ? Math.min(Math.max(parseInt(req.query["limit"], 10) || 50, 1), 200)
      : 50;
    const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
    // requireAgentRun named the run's user; the org is theirs.
    const requesterId = getRequesterId(req);
    const orgId = getOrgId(req)
      ?? (requesterId
        ? (await prisma.user.findUnique({ where: { id: requesterId }, select: { orgId: true } }))?.orgId
        : undefined);
    if (!orgId) {
      log.warn(`[runs/by-agent] orgId is required requesterId=${requesterId ?? "none"} slug=${slug}`);
      res.status(400).json({ success: false, error: "orgId is required" });
      return;
    }

    // Existence check — return 404 instead of empty array so the agent can
    // distinguish "this agent doesn't exist" (typo) from "no recent runs"
    // (real but quiet agent).
    const agent = await agentRepository.findBySlug(slug, orgId);
    if (!agent) {
      log.warn(`[runs/by-agent] agent org-scoped miss slug=${slug} orgId=${orgId ?? "none"} requesterId=${requesterId ?? "none"}`);
      res.status(404).json({ success: false, error: `agent "${slug}" not found` });
      return;
    }

    // Any agent the run's person may see: its runs in the org are openly inspectable (metadata;
    // only the person's own runs keep their text, below).
    addGrant("AgentRun", { orgId, agentSlug: slug }, { read: true });
    const runs = await agentRunRepository.listByAgentSlug(slug, orgId, {
      since,
      limit,
      ...(status ? { status } : {}),
    });

    res.json({
      success: true,
      data: {
        agentSlug: slug,
        agentName: agent.name,
        sinceDays,
        limit,
        ...(status ? { statusFilter: status } : {}),
        totalReturned: runs.length,
        // The run's user sees their own task snippets; everyone else's runs are metadata.
        runs: ownTextOnly(runs, requesterId ? await userIdAliasesFor(requesterId) : [], agentOwnedRunAgent(principalOf(req))),
      },
    });
  } catch (err) {
    log.error("[runs] /by-agent error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// GET /runs/session/export — download a full session (thread + agent) as Claude Code .jsonl or markdown.
// Must be declared BEFORE /:sessionId so the literal path takes precedence.
router.get("/session/export", guard({ who: ["user"], query: { conversationId: read, agentSlug: exportAgent }, required: ["conversationId", "agentSlug"] }), async (req: Request, res: Response) => {
  try {
    const userId = getRequesterId(req);
    if (!userId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    const conversationId = typeof req.query["conversationId"] === "string" ? req.query["conversationId"] : undefined;
    const agentSlug = typeof req.query["agentSlug"] === "string" ? req.query["agentSlug"] : undefined;
    const format = typeof req.query["format"] === "string" ? req.query["format"] : "claude-code";
    if (!conversationId || !agentSlug) {
      res.status(400).json({ success: false, error: "conversationId and agentSlug are required" });
      return;
    }
    if (format !== "claude-code" && format !== "markdown" && format !== "claude-project") {
      res.status(400).json({ success: false, error: "format must be 'claude-code', 'markdown', or 'claude-project'" });
      return;
    }

    // Fetch all runs in the session, oldest first. listByUser already enforces userId ownership.
    const runs = await agentRunRepository.listByUser(getRequesterAliases(req), { conversationId, agentSlug, limit: 200 });
    if (runs.length === 0) {
      res.status(404).json({ success: false, error: "No runs found for this session" });
      return;
    }
    const ordered = runs.slice().sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());

    const exportRuns: SessionExportRun[] = ordered.map((r) => ({
      sessionId: r.sessionId,
      agentSlug: r.agentSlug,
      task: r.task,
      result: r.result,
      error: r.error,
      status: r.status,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      toolInvocations: Array.isArray(r.toolInvocations) ? (r.toolInvocations as unknown as SessionExportRun["toolInvocations"]) : null,
    }));

    // Use latest run's sessionId as the canonical file id — matches what users see in the drawer.
    const canonicalSessionId = ordered[ordered.length - 1]!.sessionId;

    if (format === "markdown") {
      const body = renderMarkdown(exportRuns, { agentSlug, conversationId });
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${canonicalSessionId}.md"`);
      res.send(body);
      return;
    }

    if (format === "claude-project") {
      // Full zip bundle: CLAUDE.md (agent prompt) + .claude/agents/*.md (subagents) + .claude/skills/*.md (attached skills) + session jsonl + README
      const agentRow = await agentRepository.findBySlugWithRelations(agentSlug, getOrgId(req));
      if (!agentRow) {
        log.warn(`[runs/export] agent org-scoped miss slug=${agentSlug} orgId=${getOrgId(req) ?? "none"} conversationId=${conversationId ?? "none"}`);
        res.status(404).json({ success: false, error: "Agent not found" });
        return;
      }
      const skills = (agentRow.skills ?? []).map((as) => ({
        slug: as.skill.slug,
        name: as.skill.name,
        description: as.skill.description ?? "",
        content: as.skill.content ?? "",
        // Ship the skill's bundled files (scripts/, assets, …) too. Without
        // this the SKILL.md loaded but its `scripts/` folder was silently
        // dropped on the top-level /run path — only the subagent/callable
        // resolvers included files — so a skill that shells out to its own
        // scripts appeared "loaded" but its scripts never materialized in the
        // session. Mirrors subagent-resolver.ts.
        ...((as.skill.files?.length ?? 0) > 0
          ? {
              files: as.skill.files.map((f) => ({
                relativePath: f.relativePath,
                content: f.content,
                contentType: f.contentType ?? undefined,
              })),
            }
          : {}),
      }));
      const zipBuffer = await renderClaudeProjectZip({
        agent: {
          slug: agentRow.slug,
          name: agentRow.name,
          description: agentRow.description ?? "",
          systemPrompt: agentRow.systemPrompt ?? "",
        },
        skills,
        runs: exportRuns,
        sessionId: canonicalSessionId,
      });
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${canonicalSessionId}.zip"`);
      res.send(zipBuffer);
      return;
    }

    // claude-code jsonl
    const body = renderClaudeCodeJsonl(exportRuns, canonicalSessionId);
    res.setHeader("Content-Type", "application/jsonl; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${canonicalSessionId}.jsonl"`);
    res.send(body);
  } catch (err) {
    log.error("[runs] session export error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// GET /runs/:sessionId — single run detail
router.get("/:sessionId", guard({ who: ["user"], params: { sessionId: own } }), async (req: Request<{ sessionId: string }>, res: Response) => {
  try {
    const userId = getRequesterId(req);
    if (!userId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    const run = await agentRunRepository.findBySessionId(req.params.sessionId);
    if (!run) {
      res.status(404).json({ success: false, error: "Run not found" });
      return;
    }
    // The row may be keyed by either verified id form of this caller.
    if (!matchesAuthenticatedUserId(req, run.userId)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    res.json({ success: true, data: run });
  } catch (err) {
    log.error("[runs] get error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// POST /runs/:sessionId/share — promote an offline CLI session into Spaces.
router.post("/:sessionId/share", guard({ who: ["user"], params: { sessionId: own }, body: { channelId: channel } }), async (req: Request<{ sessionId: string }>, res: Response) => {
  const { sessionId } = req.params;
  try {
    const requesterId = getRequesterId(req);
    if (!requesterId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }

    const run = await prisma.agentRun.findUnique({ where: { sessionId } });
    if (!run) {
      res.status(404).json({ success: false, error: "Run not found" });
      return;
    }
    if (!matchesAuthenticatedUserId(req, run.userId)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }

    const body = (req.body ?? {}) as { channelId?: unknown; deliverTo?: unknown };
    const channelId = typeof body.channelId === "string" && body.channelId.trim()
      ? body.channelId.trim()
      : undefined;
    const deliverTo = body.deliverTo;
    if (!channelId && deliverTo !== "dm") {
      res.status(400).json({ success: false, error: "channelId or deliverTo='dm' is required" });
      return;
    }
    if (deliverTo !== undefined && deliverTo !== "dm") {
      res.status(400).json({ success: false, error: "deliverTo must be 'dm'" });
      return;
    }

    const agent = await prisma.agent.findUnique({
      where: { orgId_slug: { orgId: run.orgId, slug: run.agentSlug } },
      select: {
        id: true,
        name: true,
        spacesAppId: true,
      },
    });
    // The run carries no Spaces workspace: post in the agent's only workspace.
    const bot: BotRef | null = agent ? { clawAgentId: agent.id, workspaceId: null } : null;
    const botAuth = bot ? await getAgentBotAuth(bot.clawAgentId, bot.workspaceId) : null;
    if (!agent || !bot || !botAuth || !agent.spacesAppId) {
      res.status(409).json({
        success: false,
        error: `Agent "${run.agentSlug}" is not added to a single Xyne Spaces workspace`,
      });
      return;
    }

    let targetChannelId = channelId;
    if (!targetChannelId && deliverTo === "dm") {
      targetChannelId = await getDmChannelForUserAndAgent(requesterId, agent.id) ?? undefined;
      if (!targetChannelId) {
        res.status(409).json({
          success: false,
          error: `Could not resolve an existing Xyne Spaces DM with agent "${run.agentSlug}"`,
        });
        return;
      }
    }

    const result = truncateForShare(run.result ?? "(Session completed with no result.)", 4_000, "Result truncated for sharing");
    const originalTask = truncateForShare(run.task, 500, "Original task truncated");
    const markdownText = [
      `Continuing a session started offline with ${agent.name}`,
      result,
      quoteMarkdown(`Original task\n${originalTask}`),
    ].join("\n\n");

    const postResult = (await spacesAppFetch("/chat/postMessage", {
      channelId: targetChannelId,
      markdownText,
      userId: botAuth.botUserId,
      metadata: { contentFormat: "markdown" },
    }, bot)) as { conversationId?: string; messageId?: string };
    const newConversationId = postResult.conversationId;
    const messageId = postResult.messageId;
    if (!newConversationId || !messageId) {
      throw new Error("Spaces postMessage response did not include conversationId and messageId");
    }

    let continuity = false;
    if (!run.conversationId) {
      log.warn(`[runs/share] no source conversation sessionId=${sessionId} agent=${run.agentSlug}`);
    } else {
      const sourcePrefix = `claw-sessions/${run.conversationId}_${run.agentSlug}/`;
      const destinationPrefix = `claw-sessions/${newConversationId}_${run.agentSlug}/`;
      try {
        const sourceObjects = (await gcsService.listFiles(sourcePrefix)).filter((name) => {
          const relativePath = name.slice(sourcePrefix.length);
          return relativePath.length > 0 && !relativePath.startsWith("debug/");
        });
        if (sourceObjects.length === 0) {
          log.warn(`[runs/share] session archive missing sessionId=${sessionId} source=${sourcePrefix}`);
        } else {
          for (const sourceObject of sourceObjects) {
            const relativePath = sourceObject.slice(sourcePrefix.length);
            const content = await gcsService.getFileBuffer(sourceObject);
            const metadata = await gcsService.getMetadata(sourceObject);
            await gcsService.uploadFile(
              content,
              `${destinationPrefix}${relativePath}`,
              metadata.contentType ?? "application/octet-stream",
            );
          }
          continuity = true;
        }
      } catch (err) {
        log.warn(
          `[runs/share] continuity copy failed sessionId=${sessionId} agent=${run.agentSlug}: ${errMsg(err)}`,
        );
      }
    }

    log.info(
      `[runs/share] shared sessionId=${sessionId} agent=${run.agentSlug} target=${deliverTo === "dm" && !channelId ? "dm:" : "channel:"}${targetChannelId} by-user=${requesterId} continuity=${continuity}`,
    );
    res.json({
      success: true,
      data: {
        channelId: targetChannelId,
        conversationId: newConversationId,
        messageId,
        continuity,
      },
    });
  } catch (err) {
    log.error(`[runs/share] error sessionId=${sessionId}:`, err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// POST /runs/by-message/:chatMessageId/rate — thumbs up/down + optional comment,
// keyed by the assistant ChatMessage id (available to the client the instant a
// turn completes, unlike the run sessionId which lags behind a /messages fetch).
router.post(
  "/by-message/:chatMessageId/rate",
  guard({ who: ["user"] }),
  async (req: Request<{ chatMessageId: string }>, res: Response) => {
    try {
      const userId = getRequesterId(req);
      if (!userId) {
        res.status(401).json({ success: false, error: "Unauthorized" });
        return;
      }
      const { rating, comment } = req.body as { rating?: string; comment?: string | null };
      if (rating !== "up" && rating !== "down") {
        res.status(400).json({ success: false, error: "rating must be 'up' or 'down'" });
        return;
      }
      const result = await agentRunRepository.rateByChatMessageId(
        req.params.chatMessageId,
        getRequesterAliases(req),
        rating,
        comment ?? null,
      );
      if (result.count === 0) {
        res.status(404).json({ success: false, error: "Run not found for message" });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      log.error("[runs] rate-by-message error:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  },
);

// POST /runs/:sessionId/rate — thumbs up/down + optional comment
router.post("/:sessionId/rate", guard({ who: ["user"], params: { sessionId: own } }), async (req: Request<{ sessionId: string }>, res: Response) => {
  try {
    const userId = getRequesterId(req);
    if (!userId) {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    const { rating, comment } = req.body as { rating?: string; comment?: string | null };
    if (rating !== "up" && rating !== "down") {
      res.status(400).json({ success: false, error: "rating must be 'up' or 'down'" });
      return;
    }
    const run = await agentRunRepository.findBySessionId(req.params.sessionId);
    if (!run) {
      res.status(404).json({ success: false, error: "Run not found" });
      return;
    }
    if (!matchesAuthenticatedUserId(req, run.userId)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    await agentRunRepository.rate(req.params.sessionId, getRequesterAliases(req), rating, comment ?? null);
    res.json({ success: true });
  } catch (err) {
    log.error("[runs] rate error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

export const runsRouter = router;
export const runsInternalRouter = internalRouter;
