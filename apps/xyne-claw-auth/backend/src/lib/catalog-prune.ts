/**
 * Whether one person's tool listing may prune the shared per-serverType tool catalog
 * (tool-sync.ts), which every org's agent-config picker reads: only an org admin, and only for
 * their own org's custom connector. Anyone else's listing only adds the tools it saw.
 */
import { prisma } from "../db.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { isPerson, type Principal } from "../acl/principal.js";

export async function mayPruneCatalog(p: Principal | undefined, serverType: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const server = await prisma.mcpServer.findUnique({ where: { type: serverType }, select: { custom: { select: { orgId: true } } } });
  if (server?.custom?.orgId !== p.orgId) return false;
  return isOrgAdmin(p.userId, p.orgId);
}
