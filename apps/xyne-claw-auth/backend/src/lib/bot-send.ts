import { expandSpacesMentions } from "xyne-claw-shared/mcp/mention-transform";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { BotNotInChannelError } from "./flow-action-error.js";
import { internalFetch } from "./safe-fetch.js";
import { botBearer, spacesBotUrl, type BotRef } from "./spaces-bot.js";

const log = createLogger("bot-send");

/** The bot's own send tool on the Spaces servers (and its legacy name). */
const BOT_SEND_TOOLS: ReadonlySet<string> = new Set(["apps-send-message", "spaces-send-message"]);
const BOT_SEND_SERVERS: ReadonlySet<string> = new Set(["xyne-spaces-app-tools", "xyne-spaces"]);

/** It runs without approval until its conversation has used the person's own connection; then the
 *  data plane asks for a card (routes/mcp.ts `needsApproval`). */
export function isBotSend(serverType: string, tool: string): boolean {
  return BOT_SEND_SERVERS.has(serverType) && BOT_SEND_TOOLS.has(tool);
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
  const post = async (path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await internalFetch(spacesBotUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await botBearer(bot)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) {
      const refusal = `Spaces ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`;
      throw NOT_IN_CHANNEL_RE.test(refusal) ? new BotNotInChannelError(refusal) : new Error(refusal);
    }
    return (await r.json()) as Record<string, unknown>;
  };
  const param = (name: string): string | undefined => {
    const v = params[name];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };

  const text = expandSpacesMentions(String(params["content"] ?? ""));
  const targetUserId = param("targetUserId");
  const targetChannelId = param("targetChannelId");
  const conversationId = param("conversationId");

  if (targetUserId) {
    const channelId = (await post("/channel/openDm", { targetUserId }))["channelId"];
    if (!channelId) throw new Error("Spaces returned no channelId for the bot's DM");
    await post("/chat/postMessage", { channelId, text });
    return "Message sent.";
  }
  if (!targetChannelId) {
    await post("/chat/postMessage", conversationId ? { conversationId, text } : { channelId: param("channelId"), text });
    return "Message sent.";
  }

  // Joining first lets the bot post in a public channel it isn't in yet; if it can't, the post says why.
  const joined = await post(`/channel/${encodeURIComponent(targetChannelId)}/join`, {}).catch((err: unknown) => {
    log.warn(`[bot-send] could not join channel ${targetChannelId}: ${errMsg(err)}`);
    return {} as Record<string, unknown>;
  });
  await post("/chat/postMessage", { channelId: targetChannelId, text });
  const sent = `Posted in #${typeof joined["channelName"] === "string" ? joined["channelName"] : targetChannelId}.`;
  const source = param("sourceConversationId") ?? conversationId;
  if (source) {
    await post("/chat/postMessage", { conversationId: source, text: sent }).catch((err: unknown) => {
      log.warn(`[bot-send] confirmation not posted: ${errMsg(err)}`);
    });
  }
  return sent;
}
