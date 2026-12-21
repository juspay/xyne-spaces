/**
 * A person's MCP connections (UserMcpConnection), by id.
 *
 *   own   a connection of the person's own (any of their ids)
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  return isPerson(p) && !!(await prisma.userMcpConnection.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}
