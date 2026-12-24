import { expandSpacesMentions } from "xyne-claw-shared/mcp/mention-transform";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { BotNotInChannelError } from "./flow-action-error.js";
import { getUsersByIds } from "xyne-claw-shared/mcp/spaces-api/users";
import { spacesAppFetch, spacesBot } from "../surfaces/spaces/client.js";
import { agentSpacesAuthContext, resolveAgentSpacesAuth } from "../surfaces/spaces/user-auth.js";
import { getSpacesPostTarget } from "./spaces-post-target.js";
import type { BotRef } from "./spaces-bot.js";
import { isAgentRunUser } from "./agent-owned-run.js";
import { spacesUserIdForClawUser } from "./users-jit.js";

const log = createLogger("bot-send");

/** The bot's own send tool on the Spaces servers (and its legacy name). */
const BOT_SEND_TOOLS: ReadonlySet<string> = new Set(["apps-send-message", "spaces-send-message"]);
const BOT_SEND_SERVERS: ReadonlySet<string> = new Set(["xyne-spaces-app-tools", "xyne-spaces"]);

/** The data plane says when it needs a card (routes/mcp.ts `needsApproval`): to anywhere but the
 *  run's own chat or its person, and anywhere once its conversation has used the person's own
 *  connection. */
export function isBotSend(serverType: string, tool: string): boolean {
  return BOT_SEND_SERVERS.has(serverType) && BOT_SEND_TOOLS.has(tool);
}

/** The run's person as the bot's workspace knows them, for the data plane: it lets the bot's message to
 *  them go without a card. Not known: it asks for one. */
export async function botSendPerson(userId: string, workspaceId: unknown): Promise<{ person?: string }> {
  if (typeof workspaceId !== "string" || !workspaceId || isAgentRunUser(userId)) return {};
  const person = await spacesUserIdForClawUser(userId, workspaceId).catch(() => null);
  return person ? { person } : {};
}

/** Where a send goes: the first of its targets that is set, as the tool itself picks (shared spaces-tools/app-tools.ts). */
export function botSendTarget(params: Record<string, unknown>): { personId: string } | { conversationId: string } | { channelId: string; join?: true } | null {
  const param = (name: string): string | undefined => {
    const v = params[name];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const [personId, joined, conversationId, channelId] = ["targetUserId", "targetChannelId", "conversationId", "channelId"].map(param);
  if (personId) return { personId };
  if (joined) return { channelId: joined, join: true };
  if (conversationId) return { conversationId };
  return channelId ? { channelId } : null;
}

/** Who a send reaches, for its approval card: the names Spaces has, never the agent's words. */
export async function botSendRecipient(
  params: Record<string, unknown>,
  agent: { clawAgentId?: string | null | undefined; workspaceId?: string | null | undefined },
  userId: string,
): Promise<string> {
  const to = botSendTarget(params);
  if (!to) return "nobody";
  // A name is shown as code, so it can't render as a link or formatting.
  const code = (v: string): string => `\`${v.replace(/[`\s]+/g, " ").trim()}\``;
  const auth = await resolveAgentSpacesAuth({ ...agent, clawAgentId: agent.clawAgentId, userId, caller: "write-action" });
  const spaces = auth && agentSpacesAuthContext(auth);
  if ("personId" in to) {
    const user = spaces && (await getUsersByIds([to.personId], spaces).catch(() => []))[0];
    return user?.name ? `${code(`${user.name} (${user.email})`)} in a direct message` : `a person I couldn't look up: ${code(to.personId)}`;
  }
  const found = spaces && (await getSpacesPostTarget("channelId" in to ? { channelId: to.channelId } : to, spaces));
  const kind = "channelId" in to ? "" : "a thread in ";
  if (found?.directMessage?.with.length) return `${kind}a direct message with ${code(found.directMessage.with.join(", "))}`;
  if (found?.channelName) return `${kind}${code(`#${found.channelName}`)}`;
  return "channelId" in to ? `a channel I couldn't look up: ${code(to.channelId)}` : `a thread I couldn't look up: ${code(to.conversationId)}`;
}

/** Spaces' refusals for a channel the bot isn't in; a private one is reported as not found. */
const NOT_IN_CHANNEL_RE = /^Spaces (?:403: .*Bot does not have channel access|404: .*Channel not found)/s;

/**
 * Post an approved send as the agent's bot. The bot's send tool (isBotSend)
 * posts with the bot's token, not as the person, so an approved one is posted here
 * rather than through the path for writes made as the person. It goes where the tool itself would
 * send it (shared spaces-tools/app-tools.ts): the person's DM with the bot, else targetChannelId,
 * else the thread, else the channel.
 *
 * Returns what was sent; throws the Spaces error when nothing was.
 */
export async function sendAsBot(bot: BotRef, params: Record<string, unknown>): Promise<string> {
  // The text goes through the data plane (spacesBot, which fills markers); the zero-text routes (open a DM, join) stay on the Spaces API.
  const post = async (path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      if (path === "/chat/postMessage") return { ...(await spacesBot("chat/postMessage", { body }, bot)) };
      return (await spacesAppFetch(path, body, bot)) as Record<string, unknown>;
    } catch (err) {
      const m = /^Spaces app API (\d{3}): ([\s\S]*)$/.exec(errMsg(err));
      if (!m) throw err;
      const refusal = `Spaces ${m[1]}: ${m[2]}`;
      throw NOT_IN_CHANNEL_RE.test(refusal) ? new BotNotInChannelError(refusal) : new Error(refusal);
    }
  };
  const param = (name: string): string | undefined => {
    const v = params[name];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };

  const text = expandSpacesMentions(String(params["content"] ?? ""));
  const to = botSendTarget(params);

  if (to && "personId" in to) {
    const channelId = (await post("/channel/openDm", { targetUserId: to.personId }))["channelId"];
    if (!channelId) throw new Error("Spaces returned no channelId for the bot's DM");
    await post("/chat/postMessage", { channelId, text });
    return "Message sent.";
  }
  if (!to || "conversationId" in to || !to.join) {
    await post("/chat/postMessage", { ...to, text });
    return "Message sent.";
  }
  const targetChannelId = to.channelId;

  // Joining first lets the bot post in a public channel it isn't in yet; if it can't, the post says why.
  const joined = await post(`/channel/${encodeURIComponent(targetChannelId)}/join`, {}).catch((err: unknown) => {
    log.warn(`[bot-send] could not join channel ${targetChannelId}: ${errMsg(err)}`);
    return {} as Record<string, unknown>;
  });
  await post("/chat/postMessage", { channelId: targetChannelId, text });
  const sent = `Posted in #${typeof joined["channelName"] === "string" ? joined["channelName"] : targetChannelId}.`;
  const source = param("sourceConversationId") ?? param("conversationId");
  if (source) {
    await post("/chat/postMessage", { conversationId: source, text: sent }).catch((err: unknown) => {
      log.warn(`[bot-send] confirmation not posted: ${errMsg(err)}`);
    });
  }
  return sent;
}
