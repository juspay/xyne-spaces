/**
 * MCP connectors: the built-in ones, and the custom ones an org adds for itself.
 *
 *   guard({ who: ["user"], params: { type: connector.visible } })
 *   → visible(p, "github")   may this person's org see this connector?
 *
 * Another org's custom connector looks the same as one that doesn't exist. Seeing a connector doesn't
 * mean it may be used: that also needs it switched on and approved (lib/connector-visibility.ts).
 */
import { prisma } from "../../db.js";
import { connectorAccessSelect, isVisibleInOrg } from "../../lib/connector-visibility.js";
import { isOrgAdmin } from "../../middleware/agent-acl.js";
import { isPersonInOrg, isSelf, type Principal } from "../principal.js";

/** May `p` see this connector, by type? A built-in, or a custom one of their org. */
export async function visible(p: Principal, type: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const server = await prisma.mcpServer.findUnique({ where: { type }, select: connectorAccessSelect });
  return !!server && isVisibleInOrg(server, p.orgId);
}

/** The same, by the connector's id. */
export async function visibleById(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const server = await prisma.mcpServer.findUnique({ where: { id }, select: connectorAccessSelect });
  return !!server && isVisibleInOrg(server, p.orgId);
}

/** The connector of this type, unless it is another org's custom one: null, like a type that doesn't exist. */
export async function serverInOrg(type: string, orgId: string) {
  const server = await prisma.mcpServer.findUnique({ where: { type }, include: { custom: { select: { orgId: true } } } });
  return server?.custom && server.custom.orgId !== orgId ? null : server;
}

/** The custom connector, if it's their org's; else null. */
async function customOf(p: Principal, id: string) {
  if (!isPersonInOrg(p)) return null;
  return prisma.customConnector.findFirst({ where: { mcpServerId: id, orgId: p.orgId }, select: { ownerUserId: true } });
}

/** Is this a custom connector of their org? Anyone in the org passes, so an admin route adds org.admin. */
export async function custom(p: Principal, id: string): Promise<boolean> {
  return !!(await customOf(p, id));
}

/** Did they add this custom connector? */
export async function customOwn(p: Principal, id: string): Promise<boolean> {
  const row = await customOf(p, id);
  return !!row && isSelf(p, row.ownerUserId);
}

/** May `p` change this custom connector? Whoever added it, or an org admin. */
export async function customEdit(p: Principal, id: string): Promise<boolean> {
  const row = await customOf(p, id);
  if (!row || !isPersonInOrg(p)) return false;
  return isSelf(p, row.ownerUserId) || isOrgAdmin(p.userId, p.orgId);
}
