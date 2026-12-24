import { prisma } from "../db.js";
import { servicePrincipal } from "../acl/identity.js";
import { runAs } from "../acl/principal.js";
import type { SessionContext } from "./session-context.js";

export function sessionRun(sessionId: string) {
  return runAs(servicePrincipal("run-lookup"), () => prisma.agentRun.findUnique({
    where: { sessionId },
    select: {
      userId: true, orgId: true, agentSlug: true, conversationId: true, channelId: true, workspaceId: true, task: true,
      triggerSource: true, scheduledJobId: true, canvasConversationId: true,
    },
  }));
}

export function contextFromRun(
  run: NonNullable<Awaited<ReturnType<typeof sessionRun>>>,
  agent: { id: string; spacesAppId: string | null; spacesAppUserId: string | null } | null,
): SessionContext {
  return {
    mentionedUserId: run.userId,
    senderId: run.userId,
    targetUserId: run.userId,
    senderName: "",
    channelId: run.channelId ?? "",
    channelName: "",
    conversationId: run.conversationId ?? "",
    task: run.task,
    agentSlug: run.agentSlug,
    agentOrgId: run.orgId,
    ...(agent ? { agentId: agent.id } : {}),
    responseMode: "conversation",
    bot: { clawAgentId: agent?.id ?? "", workspaceId: run.workspaceId },
    spacesAppId: agent?.spacesAppId ?? "",
    spacesAppUserId: agent?.spacesAppUserId ?? "",
    ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
  };
}
