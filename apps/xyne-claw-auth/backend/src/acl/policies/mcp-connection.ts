/**
 * A person's own sign-ins to MCP connectors, such as their GitHub account, by id.
 *
 *   guard({ who: ["user"], params: { userId: userAcl.self, id: mcpConnection.own } })
 *   → own(p, "connection-1")   is this their connection?
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

/** Is this their own connection? Nobody else passes, admins included. */
export async function own(p: Principal, id: string): Promise<boolean> {
  return isPerson(p) && !!(await prisma.userMcpConnection.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}
