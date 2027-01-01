import { Router, type Response } from "express";
import { guard } from "../acl/guard.js";
import { isPersonInOrg, principalOf } from "../acl/principal.js";
import * as org from "../acl/policies/org.js";
import { hiddenToolSources } from "./tools.js";
import { errMsg } from "../lib/errors.js";
import { publicError, refusalStatus } from "../lib/http.js";
import { createLogger } from "../logger.js";
import { prisma } from "../db.js";
import {
  listTools,
  searchTools,
  toolIndexBankConfig,
  toolIndexBankId,
} from "../services/tool-index/index.js";

const log = createLogger("tool-index-routes");

/**
 * Operator surface for the tool catalog index. Agent-facing search lives on
 * the session-scoped route in mcp.ts instead — that one carries a run's org.
 */
export const toolIndexRouter: Router = Router();

// Disabled: not org-scoped (the one tool catalog index, shared by every org). Re-enable per org or for platform operators.
// async function requireAdmin(req: Request, res: Response): Promise<boolean> {
//   const requesterId = getRequesterId(req);
//   if (requesterId && (await isOrgAdmin(requesterId, getOrgId(req)))) return true;
//   res.status(403).json({ success: false, error: "Admin access required" });
//   return false;
// }

function fail(res: Response, err: unknown, what: string): void {
  log.warn(`[tool-index] ${what} failed: ${errMsg(err)}`);
  res.status(refusalStatus(err) ?? 500).json({ success: false, error: publicError(err) });
}

/** Catalog size against what the bank holds, plus the bank's resolved config. */
// An org admin's view: the counts are of the tools their org can see (another org's custom
// connector tools are left out, as in /tools and /search).
toolIndexRouter.get("/overview", guard({ who: ["user"], check: org.admin }), async (req, res) => {
  try {
    const p = principalOf(req);
    if (!isPersonInOrg(p)) {
      res.status(400).json({ success: false, error: "orgId is required" });
      return;
    }
    const visible = { source: { notIn: [...(await hiddenToolSources(p.orgId))] } };
    const [tools, enabled, bankConfig] = await Promise.all([
      prisma.tool.count({ where: visible }),
      prisma.tool.count({ where: { ...visible, enabled: true } }),
      toolIndexBankConfig().catch(() => ({})),
    ]);
    res.json({ success: true, data: { tools, enabled, bankId: toolIndexBankId(), bankConfig } });
  } catch (err) {
    fail(res, err, "overview");
  }
});

// Disabled: not org-scoped (the one tool catalog index, shared by every org). Re-enable per org or for platform operators.
// /** Full rebuild. Idempotent — unchanged tools are skipped by content hash. */
// toolIndexRouter.post("/rebuild", async (req, res) => {
//   if (!(await requireAdmin(req, res))) return;
//   try {
//     res.json({ success: true, data: await rebuildToolIndex() });
//   } catch (err) {
//     fail(res, err, "rebuild");
//   }
// });

/** Recall tester — the debug loop for "why was my tool not found?". */
// Always within the caller's org: another org's private connector tools are left out.
toolIndexRouter.post("/search", guard({ who: ["user"], check: org.member }), async (req, res) => {
  try {
    const p = principalOf(req);
    if (!isPersonInOrg(p)) {
      res.status(400).json({ success: false, error: "orgId is required" });
      return;
    }
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
    const opts = { limit: Number(req.body?.limit) || 10, orgId: p.orgId };
    const hidden = await hiddenToolSources(p.orgId);
    const matches = (query ? await searchTools(query, opts) : await listTools(opts)).filter((m) => !hidden.has(m.source));
    res.json({ success: true, data: { mode: query ? "search" : "list", matches } });
  } catch (err) {
    fail(res, err, "search");
  }
});
