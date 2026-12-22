/**
 * POST /internal/mcp-credentials/store — the data plane hands back an MCP connection it
 * re-sealed after refreshing its OAuth token (it opens and refreshes connections; claw-auth never
 * does). Body: { scope: { org, sub, agt?, path }, ciphertext }, the vault's ciphertext sealed
 * under exactly that scope. The data plane only: its service assertion.
 *
 * The scope names the row by its natural key (lib/mcp-credential-vault.ts); the row must exist
 * and resolve to the very same scope, so a store can't move a credential to another row. The
 * ciphertext replaces `encryptedCreds` (iv/authTag null). Running sessions pick it up by
 * themselves: their fingerprint is the ciphertext's hash, and the data plane restarts the one it
 * refreshed. The user's tool lists are dropped with evictSession.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import { requireService } from "../lib/service-assertion.js";
import { mcpScopeOf, type McpRowRef } from "../lib/mcp-credential-vault.js";
import { credentialClaim } from "../lib/provider-credential-scope.js";
import { evictSession } from "../mcp/runner.js";
import { guard } from "../acl/guard.js";

const log = createLogger("mcp-credentials-internal");

const ID = z.string().min(1).max(200);
const Body = z
  .object({
    scope: z.object({ org: ID, sub: ID, agt: ID.optional(), path: z.string().min(1).max(512) }).strict(),
    ciphertext: z.string().min(1).max(1024 * 1024),
  })
  .strict();
type Scope = z.infer<typeof Body>["scope"];

/** The row a scope names, with how to write it; null when there is none. */
async function rowFor(scope: Scope): Promise<{ ref: McpRowRef; write: (data: { encryptedCreds: string; iv: null; authTag: null }) => Promise<unknown>; evict?: () => Promise<void> } | null> {
  const parts = scope.path.split("/");
  if (parts[0] !== "creds" || parts[1] !== "mcp") return null;
  const [kind, mcpServerId, slug] = [parts[2], parts[3], parts[4]];
  if (!mcpServerId) return null;
  switch (kind) {
    case "user": {
      if (parts.length !== 4) return null;
      const row = await prisma.userMcpConnection.findFirst({ where: { userId: scope.sub, mcpServerId }, include: { mcpServer: true } });
      if (!row) return null;
      return {
        ref: { kind: "user", userId: scope.sub, mcpServerId },
        write: (data) => prisma.userMcpConnection.update({ where: { id: row.id }, data }),
        evict: () => evictSession(scope.sub, row.mcpServer.type),
      };
    }
    case "agent": {
      if (parts.length !== 5 || !slug || !scope.agt) return null;
      const row = await prisma.agentMcpConnection.findFirst({ where: { agentId: scope.agt, mcpServerId, slug } });
      if (!row) return null;
      return { ref: { kind: "agent", agentId: scope.agt, mcpServerId, slug }, write: (data) => prisma.agentMcpConnection.update({ where: { id: row.id }, data }) };
    }
    case "subagent": {
      if (parts.length !== 5 || !slug || !scope.agt) return null;
      const row = await prisma.subagentMcpConnection.findFirst({ where: { subagentDefinitionId: scope.agt, mcpServerId, slug } });
      if (!row) return null;
      return {
        ref: { kind: "subagent", subagentDefinitionId: scope.agt, mcpServerId, slug },
        write: (data) => prisma.subagentMcpConnection.update({ where: { id: row.id }, data }),
      };
    }
    case "global": {
      if (parts.length !== 4) return null;
      const row = await prisma.globalMcpCredentials.findFirst({ where: { mcpServerId, orgId: scope.org } });
      if (!row) return null;
      return { ref: { kind: "global", orgId: scope.org, mcpServerId }, write: (data) => prisma.globalMcpCredentials.update({ where: { id: row.id }, data }) };
    }
    default:
      return null;
  }
}

const router: Router = Router();

router.post("/store", requireService("xyne-claw-data-plane"), guard({ who: ["service:xyne-claw-data-plane"] }), async (req: Request, res: Response) => {
  const body = Body.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  const { scope, ciphertext } = body.data;
  try {
    const row = await rowFor(scope);
    // The row's own scope (from its owner's org) must be exactly the one the ciphertext is sealed under.
    const own = row ? await mcpScopeOf(row.ref).catch(() => null) : null;
    const same = own && JSON.stringify(credentialClaim(own)) === JSON.stringify({ org: scope.org, sub: scope.sub, ...(scope.agt ? { agt: scope.agt } : {}), path: scope.path });
    if (!row || !same) {
      log.warn(`[mcp-credentials] store refused: no row for ${scope.path}`);
      res.status(404).json({ success: false, error: "no-such-connection" });
      return;
    }
    await row.write({ encryptedCreds: ciphertext, iv: null, authTag: null });
    await row.evict?.().catch((err: unknown) => log.warn(`[mcp-credentials] evict failed for ${scope.path}: ${errMsg(err)}`));
    log.info(`[mcp-credentials] stored refreshed ${scope.path}`);
    res.json({ success: true });
  } catch (err) {
    log.error(`[mcp-credentials] store ${scope.path}: ${errMsg(err)}`);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

export const mcpCredentialsInternalRouter = router;
