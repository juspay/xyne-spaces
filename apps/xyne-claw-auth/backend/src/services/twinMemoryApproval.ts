/**
 * The person's own setting for new Digital Twin memories: "auto" keeps those that may be kept
 * without asking; anything else, a missing setting too, has them wait for the person.
 */

import { prisma } from "../db.js";
import { agentRunRepository } from "../repositories/index.js";

/** Whether the person set new twin memories to be approved automatically. */
export function autoApproves(user: { digitalTwinMemoryApprovalMode?: string | null } | null | undefined): boolean {
  return user?.digitalTwinMemoryApprovalMode === "auto";
}

/**
 * Whether what the twin itself writes in run `sessionId` (a memory, a memory file) is kept without
 * asking: with automatic approval, in a run the person's own message started.
 */
export async function twinWritesDirectly(sessionId: string, userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { digitalTwinMemoryApprovalMode: true } });
  return autoApproves(user) && (await agentRunRepository.startedByPerson(sessionId, userId));
}
