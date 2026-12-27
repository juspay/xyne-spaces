/**
 * Where a run may read its person's Brain: only where that person alone reads the answer. A Brain is private to one person, and
 * a run answers everyone in its channel or thread; what others wrote there could also ask it for the search.
 *
 * Allowed: the Brain agent's own runs, a chat with Claw (Ask AI, the Claw chat), and a one-to-one DM with the agent. Anything
 * else, and anything that can't be told, is refused.
 */
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { BRAIN_BUILD_AGENT_SLUG, SPACES_BRAIN_TOOL_NAMES } from "xyne-claw-shared/mcp/spaces-tool-names";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { isDirectChatConversation } from "./conversation-kind.js";
import { errMsg } from "./errors.js";
import type { SessionContext } from "./session-context.js";
import { getAgentBotAuth } from "./spaces-bot.js";

const log = createLogger("brain-answers");

export const BRAIN_READ_REFUSED =
  "The user's second brain is private, and others can read the answer here. Don't answer from it: say they can ask you in a direct chat with you.";

/** Whether `tool` reads the person's Brain. */
export const isBrainReadTool = (tool: string): boolean => SPACES_BRAIN_TOOL_NAMES.includes(tool);

/** Whether only the run's person reads what the run answers (see the file comment). */
export async function answersOnlyItsPerson(sessionId: string, context: SessionContext | null): Promise<boolean> {
  try {
    const run = await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true, conversationId: true, channelId: true } });
    if ((context?.agentSlug ?? run?.agentSlug) === BRAIN_BUILD_AGENT_SLUG) return true;
    // An answer sent on somewhere else: an automation's, an email draft's, another messenger's.
    if (context && (context.isAutomation || context.externalResultCallback || context.resultForwardUrl || context.slackDelivery || context.channelDelivery)) return false;
    const conversationId = context?.conversationId || run?.conversationId;
    if (isDirectChatConversation(conversationId)) return true;

    const channelId = context?.channelId || run?.channelId;
    if (!channelId || !context) return false;
    const bot = await getAgentBotAuth(context.bot?.clawAgentId ?? context.agentId, context.bot?.workspaceId ?? context.workspaceId);
    if (!bot) return false;
    const { channels } = await listChannels({ ids: [channelId], members: 3 }, { agentToken: bot.token, workspaceId: bot.workspaceId, baseUrl: CONFIG.spacesInternalUrl });
    const dm = channels.find((channel) => channel.id === channelId && channel.scopeType === "DM");
    const members = dm?.members?.map((member) => member.userId) ?? [];
    // The person and the agent itself: in a DM of two people, the other one would read it.
    return members.length === 2 && members.includes(bot.botUserId);
  } catch (err) {
    log.warn(`[brain-answers] could not tell who reads the answer of session=${sessionId}: ${errMsg(err)}`);
    return false;
  }
}
