import { Router, type Request, type Response } from "express";
import { parseIntParam } from "../lib/metrics-core.js";
import {
  UsageError,
  fetchSessionTimeline,
  fetchToolUsage,
  fetchUnpricedModels,
  fetchUsageBreakdown,
  fetchUsageOptions,
  fetchUsageSeries,
  fetchUsageSummary,
  ingestLlmCalls,
  listPriceHistory,
  listPrices,
  parseGroupBy,
  resolveUsageQuery,
} from "../lib/llm-usage.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { addGrant, type Principal } from "../acl/principal.js";
import { read } from "../acl/policies/conversation.js";
import { agentAdmin, member } from "../acl/policies/org.js";

const log = createLogger("usage-routes");

/** Dashboard reads, mounted at /usage behind requireAuth. */
export const usageRouter = Router();

/** xyne-claw's per-call reports, mounted at /internal/llm-usage behind requireStrictS2S. */
export const usageInternalRouter = Router();

function sendError(res: Response, route: string, err: unknown): void {
  if (err instanceof UsageError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  log.error(`[usage${route}] error:`, err);
  res.status(500).json({ error: "usage query failed" });
}

const handle = (route: string, fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    const body = await fn(req);
    if (body === null) res.status(404).json({ error: "not found" });
    else res.set("Cache-Control", "private, no-store").json(body);
  } catch (err) {
    sendError(res, route, err);
  }
};

/**
 * One conversation's calls: an agent admin reads the org's (the conversation's runs and title are
 * opened for the request), anyone else their own.
 */
async function sessionView(p: Principal, req: Request): Promise<boolean> {
  if (!member(p)) return false;
  if (p.kind === "user" && p.orgId && (await agentAdmin(p))) {
    const conversationId = String(req.params["conversationId"]);
    addGrant("AgentRun", { orgId: p.orgId, conversationId }, { read: true });
    addGrant("ChatConversationMeta", { orgId: p.orgId, conversationId }, { read: true });
  }
  return true;
}

usageRouter.get("/summary", guard({ who: ["user"], check: member }), handle("/summary", async (req) => fetchUsageSummary(await resolveUsageQuery(req))));

usageRouter.get("/series", guard({ who: ["user"], check: member }), handle("/series", async (req) =>
  fetchUsageSeries(await resolveUsageQuery(req), parseGroupBy(req.query["groupBy"], "agent"), parseIntParam(req.query["top"], 5, 1, 12), req.query["metric"] === "tokens" ? "tokens" : "cost")));

usageRouter.get("/breakdown", guard({ who: ["user"], check: member }), handle("/breakdown", async (req) =>
  fetchUsageBreakdown(await resolveUsageQuery(req), parseGroupBy(req.query["groupBy"], "agent"), {
    sort: typeof req.query["sort"] === "string" ? req.query["sort"] : undefined,
    dir: typeof req.query["dir"] === "string" ? req.query["dir"] : undefined,
    search: typeof req.query["q"] === "string" ? req.query["q"] : undefined,
    limit: parseIntParam(req.query["limit"], 50, 1, 500),
    offset: parseIntParam(req.query["offset"], 0, 0, 1_000_000),
  })));

usageRouter.get("/sessions/:conversationId", guard({ who: ["user"], params: { conversationId: read }, check: sessionView }), handle("/sessions", async (req) =>
  fetchSessionTimeline(await resolveUsageQuery(req), String(req.params["conversationId"]))));

usageRouter.get("/tools", guard({ who: ["user"], check: member }), handle("/tools", async (req) => ({ rows: await fetchToolUsage(await resolveUsageQuery(req)) })));

usageRouter.get("/options", guard({ who: ["user"], check: member }), handle("/options", async (req) => fetchUsageOptions(await resolveUsageQuery(req))));

// Disabled: not org-scoped (the global LLM price list, shared by every org). Re-enable per org or for platform operators.
// /** Prices are global (provider list prices and our own hosted models), so only claw admins edit them. */
// async function requirePriceAdmin(req: Request): Promise<string> {
//   const userId = String(req.headers["x-user-id"] ?? "");
//   if (!userId) throw new UsageError(401, "x-user-id header is required");
//   if (!(await isOrgAdmin(userId, getOrgId(req)))) throw new UsageError(403, "only org admins can manage prices");
//   return userId;
// }

// Read-only: the price edits below are disabled, so no one can edit (canEdit false).
usageRouter.get("/prices", guard({ who: ["user"], check: member }), handle("/prices", async (req) => {
  const q = await resolveUsageQuery(req);
  const [prices, unpriced, history] = await Promise.all([listPrices(), q.isAdmin ? fetchUnpricedModels(q.orgId) : null, q.isAdmin ? listPriceHistory() : null]);
  return { canEdit: false, prices, unpriced, history };
}));

// Disabled: not org-scoped (the global LLM price list, shared by every org). Re-enable per org or for platform operators.
// usageRouter.put("/prices", handle("/prices", async (req) => {
//   const userId = await requirePriceAdmin(req);
//   const input = parsePriceInput(req.body);
//   if ("error" in input) throw new UsageError(400, input.error);
//   return upsertPrice(input, userId);
// }));

// Disabled: not org-scoped (the global LLM price list, shared by every org). Re-enable per org or for platform operators.
// usageRouter.delete("/prices/:id", handle("/prices", async (req) => {
//   const userId = await requirePriceAdmin(req);
//   const repriced = await deletePrice(String(req.params["id"]), userId);
//   return repriced === null ? null : { repriced };
// }));

usageInternalRouter.post("/", guard({ who: ["service:xyne-claw", "service:xyne-claw-auth"] }), async (req: Request, res: Response) => {
  const events = (req.body as { events?: unknown })?.events;
  if (!Array.isArray(events)) {
    res.status(400).json({ error: "events must be an array" });
    return;
  }
  try {
    res.json(await ingestLlmCalls(events));
  } catch (err) {
    log.error("[usage/ingest] error:", err);
    res.status(500).json({ error: "ingest failed" });
  }
});
