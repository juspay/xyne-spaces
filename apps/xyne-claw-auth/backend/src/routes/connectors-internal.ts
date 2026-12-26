import { Router, type Request, type Response } from "express";
import { availableServerTypesSafe } from "../lib/connector-availability.js";
import { connectorAccessSelect, isUsableInOrg } from "../lib/connector-visibility.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { isPerson, principalOf } from "../acl/principal.js";

const log = createLogger("connectors-internal");

const MAX_TYPES = 12;

export const connectorsInternalRouter = Router();

connectorsInternalRouter.post("/available", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { serverTypes?: unknown };
  // The run's user and agent, from its token (requireAgentRun), never the body.
  const userId = req.session?.userId ?? "";
  const agentSlug = req.session?.agentSlug;
  const serverTypes = Array.isArray(body.serverTypes)
    ? [
        ...new Set(
          body.serverTypes
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim().toLowerCase())
            .filter((t) => t.length > 0),
        ),
      ].slice(0, MAX_TYPES)
    : [];

  if (!userId || serverTypes.length === 0) {
    res.json({ success: true, connected: [], known: false });
    return;
  }

  // The run's org: an agent's own run has no user row to look one up from.
  const p = principalOf(req);
  const orgId = isPerson(p) ? p.orgId : undefined;
  const available = await availableServerTypesSafe(userId, serverTypes, { agentSlug, agentOrgId: orgId });
  if (!available) {
    log.warn(`[connectors-internal] availability unknown for user ${userId}`);
    res.json({ success: true, connected: [], known: false });
    return;
  }

  let existing: string[] = [];
  try {
    const rows = await prisma.mcpServer.findMany({
      where: { type: { in: serverTypes }, enabled: true },
      select: connectorAccessSelect,
    });
    existing = rows.filter((r) => isUsableInOrg(r, orgId)).map((r) => r.type);
  } catch (err) {
    log.warn(
      `[connectors-internal] catalog lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    res.json({ success: true, connected: serverTypes.filter((t) => available.has(t)), known: true });
    return;
  }

  res.json({
    success: true,
    connected: serverTypes.filter((t) => available.has(t)),
    existing: serverTypes.filter((t) => existing.includes(t)),
    catalogKnown: true,
    known: true,
  });
});
