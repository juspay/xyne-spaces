/**
 * MCP connectors (McpServer), by type: the built-ins, and an org's own custom connectors. Another
 * org's custom connector is not found.
 *
 *   visible     a connector the person's org can see (lib/connector-visibility.ts isVisibleInOrg)
 *   custom      a custom connector of the person's org
 *   customOwn   one they wrote
 *   customEdit  one they wrote, or any of the org's for an org admin
 */
import { prisma } from "../../db.js";
import { connectorAccessSelect, isVisibleInOrg } from "../../lib/connector-visibility.js";
import { isOrgAdmin } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

export async function visible(p: Principal, type: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const server = await prisma.mcpServer.findUnique({ where: { type }, select: connectorAccessSelect });
  return !!server && isVisibleInOrg(server, p.orgId);
}

/** By McpServer id. */
export async function visibleById(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const server = await prisma.mcpServer.findUnique({ where: { id }, select: connectorAccessSelect });
  return !!server && isVisibleInOrg(server, p.orgId);
}

async function customOf(p: Principal, id: string) {
  if (!isPerson(p) || !p.orgId) return null;
  return prisma.customConnector.findFirst({ where: { mcpServerId: id, orgId: p.orgId }, select: { ownerUserId: true } });
}

/** A custom connector of the person's org, by McpServer id (an admin reviews it). */
export async function custom(p: Principal, id: string): Promise<boolean> {
  return !!(await customOf(p, id));
}

/** A custom connector of the person's org that they wrote. */
export async function customOwn(p: Principal, id: string): Promise<boolean> {
  const row = await customOf(p, id);
  return !!row && isPerson(p) && p.ids.includes(row.ownerUserId);
}

/** A custom connector of the person's org that they wrote, or any of the org's for an org admin. */
export async function customEdit(p: Principal, id: string): Promise<boolean> {
  const row = await customOf(p, id);
  if (!row || !isPerson(p) || !p.orgId) return false;
  return p.ids.includes(row.ownerUserId) || isOrgAdmin(p.userId, p.orgId);
}
