/**
 * The Spaces app-tools server's tools: the shared Spaces registry run in app mode (the agent's
 * bot token), plus `ping` and `apps-send-message`. Run by the stdio server
 * (xyne-claw-mcp-service servers/xyne-spaces-app-tools-server.ts) or in-process by claw-auth
 * (servers.ts); the connection comes from the call's environment (call-env.ts).
 *
 * No user approval is required — the bot acts autonomously using its own app token
 * (XYNE_SPACES_APP_TOKEN, from the adapter's buildCommand).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callEnv } from "../call-env.js";
import { errMsg } from "../errors.js";
import { configuredFetch } from "../safe-fetch.js";
import { expandSpacesMentions } from "../mention-transform.js";
import { tools as spacesTools } from "./xyne-spaces-tools.js";

const appToken = (): string => callEnv("XYNE_SPACES_APP_TOKEN") ?? "";
const spacesUrl = (): string => callEnv("XYNE_SPACES_URL") ?? "";
const workspaceId = (): string => callEnv("XYNE_SPACES_WORKSPACE_ID")?.trim() ?? "";

/**
 * `@Name[userId]` → a real mention. Bare `@Name` stays text: looking names up needs claw-auth's
 * server key, which this process never holds (it has only the agent's app token).
 */
async function prepareMessageContent(rawContent: string): Promise<string> {
  return expandSpacesMentions(rawContent);
}

async function spacesAppFetch(path: string, body: Record<string, unknown>): Promise<unknown> {
  const url = `${spacesUrl()}/api/apps${path}`;
  const res = await configuredFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${appToken()}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  }, { origins: [spacesUrl()] });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Spaces app API ${res.status}: ${text.slice(0, 500)}`);
  }

  return res.json();
}

const PING_TOOL = {
  name: "ping",
  description: "Health check — returns ok immediately, no external calls.",
  inputSchema: { type: "object" as const, properties: {} },
};

const SEND_MESSAGE_TOOL = {
  name: "apps-send-message",
  description:
    "Send a message to a DIFFERENT thread or channel — NOT the one the user is chatting with you in — using the BOT'S app credentials (NOT the user's token). " +
    "The message appears in Spaces with the bot's name + avatar, not the human's. " +
    "" +
    "DO NOT use this tool to reply in the SAME thread the user is already chatting with you in — " +
    "your normal text response IS automatically posted back to that thread by the framework. " +
    "Calling this tool with the same conversationId would post a duplicate. " +
    "" +
    "Correct uses: " +
    "(a) cross-channel announcement / broadcast (use targetChannelId), " +
    "(b) run-completion pings to a different thread / channel, " +
    "(c) scheduled-job alerts the bot fires autonomously, " +
    "(d) when the user explicitly says 'post this to #other-channel as the bot'. " +
    "" +
    "Wrong uses: ANY normal answer to the user's current question (just return the text — the framework posts it). " +
    "" +
    "If the human asks you to write something on THEIR behalf (so it shows up as them), " +
    "use `user-send-message` instead. " +
    "" +
    "Mention shorthand (server-expanded): `@Name[userId]` for a user, `@Alias[group:GROUP_ID:Group Name]` " +
    "for a group, or `@channel` / `@here` for specials. Resolve userId first via spaces-users / " +
    "spaces-search / spaces-whoami — never invent one. " +
    "" +
    "Simple usage: provide conversationId (reply in a DIFFERENT thread), channelId (post in a DIFFERENT channel), " +
    "or targetUserId (open/find a bot DM with that user and post there) with content. " +
    "Use targetUserId for personal DMs; do not pass a human-human DM conversationId/channelId because the bot is not a participant there. " +
    "Cross-channel posting: provide targetChannelId to post in a different channel — the bot auto-joins PUBLIC channels " +
    "and reports failure for PRIVATE channels. When targetChannelId is set, confirms the action in the source thread.",
  inputSchema: {
    type: "object" as const,
    properties: {
      content: { type: "string", description: "Message content to post (supports HTML for @mentions)" },
      conversationId: { type: "string", description: "Reply in this conversation thread (used when no targetChannelId)" },
      channelId: { type: "string", description: "Post in this channel (used when no targetChannelId and no conversationId)" },
      targetChannelId: { type: "string", description: "Cross-channel posting: Channel ID to post in. Posts there and confirms in source thread." },
      targetUserId: { type: "string", description: "Personal DM posting: user ID to DM as the bot. Opens/finds a bot↔user DM before posting." },
      sourceConversationId: { type: "string", description: "Source conversation/thread ID for the confirmation reply when using targetChannelId (auto-detected from session if omitted)" },
    },
    required: ["content"],
  },
};

// The app-tools server is the SOLE Spaces MCP for automation/app-user runs
// (routes/mcp.ts injects it INSTEAD of the user `xyne-spaces` server for those
// runs). So it must surface the full Spaces toolset — reuse the SAME shared
// registry the user server uses, running every tool in app mode. Local `ping`
// + `apps-send-message` are app-tools-only and are appended. For every other
// run, routes/mcp.ts reduces this server's listing to the app-only tools —
// so nothing changes for interactive users.
//
// `userOnly` tools are excluded here: this server ALWAYS runs in app mode, and
// those tools either act as the human or hit user-session-only routes — they
// could only 401. Never list a tool that cannot succeed.
const REGISTRY_TOOL_DEFS = spacesTools
  .filter((t) => !t.userOnly)
  .map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));

/** The app-tools server's tool list. */
export function appToolsList(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
  return [...REGISTRY_TOOL_DEFS, PING_TOOL, SEND_MESSAGE_TOOL];
}

/** Run one app-tools tool. */
export async function callAppTool(name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {

  if (name === "ping") {
    return { content: [{ type: "text", text: "ok" }] };
  }

  // Accept legacy `spaces-send-message` name as an alias so any agent or
  // chain config that still references the old name continues to work.
  if (name === "apps-send-message" || name === "spaces-send-message") {
    if (!appToken() || !spacesUrl()) {
      return {
        content: [{ type: "text", text: "XYNE_SPACES_APP_TOKEN or XYNE_SPACES_URL not set — server misconfigured." }],
        isError: true,
      };
    }
    try {
      const rawContent = String((args as Record<string, unknown>)["content"] ?? "");
      const conversationId = (args as Record<string, unknown>)["conversationId"] as string | undefined;
      const channelId = (args as Record<string, unknown>)["channelId"] as string | undefined;
      const targetChannelId = (args as Record<string, unknown>)["targetChannelId"] as string | undefined;
      const targetUserId = (args as Record<string, unknown>)["targetUserId"] as string | undefined;
      const sourceConversationId = ((args as Record<string, unknown>)["sourceConversationId"] as string | undefined) ?? conversationId;
      // Resolve bare `@Name` / `@email` / dotted handles first, then
      // deterministically expand bracketed shorthand into Spaces' HTML spans.
      const content = await prepareMessageContent(rawContent);

      if (targetUserId) {
        // Personal DM: a human-human DM does not include the bot, so first
        // open/find the bot↔user DM with app credentials, then post there.
        const dmRequest = workspaceId() ? { targetUserId, workspaceId: workspaceId() } : { targetUserId };
        const dm = (await spacesAppFetch("/channel/openDm", dmRequest)) as { channelId?: string };
        if (!dm.channelId) {
          throw new Error("Spaces app API returned no channelId for bot DM");
        }
        await spacesAppFetch("/chat/postMessage", { channelId: dm.channelId, text: content });
        return { content: [{ type: "text", text: `Message sent to DM with ${targetUserId}` }] };
      }

      if (!targetChannelId) {
        // Simple send: conversationId → reply in thread, channelId → post in channel
        const body = conversationId
          ? { conversationId, text: content }
          : { channelId, text: content };
        await spacesAppFetch("/chat/postMessage", body);
        return { content: [{ type: "text", text: `Message sent to ${conversationId ?? channelId}` }] };
      }

      // Cross-channel: join (idempotent) then post
      let channelName = targetChannelId;
      try {
        const joinRes = (await spacesAppFetch(`/channel/${targetChannelId}/join`, {})) as { channelName?: string };
        channelName = joinRes.channelName ?? targetChannelId;
      } catch (e) {
        const errText = errMsg(e);
        if (errText.includes("private")) {
          const failMsg = `I need to be added to #${targetChannelId} (private channel) to post there. Please add me and try again.`;
          if (sourceConversationId) {
            await spacesAppFetch("/chat/postMessage", { conversationId: sourceConversationId, text: failMsg }).catch(() => {});
          }
          return { content: [{ type: "text", text: failMsg }], isError: true };
        }
        // Non-fatal join error — still attempt the post
        console.error("[apps-send-message] join failed (will still attempt post):", e);
      }

      await spacesAppFetch("/chat/postMessage", { channelId: targetChannelId, text: content });

      const confirmMsg = `Posted in #${channelName}`;
      if (sourceConversationId) {
        await spacesAppFetch("/chat/postMessage", { conversationId: sourceConversationId, text: confirmMsg }).catch(() => {});
      }

      return { content: [{ type: "text", text: confirmMsg }] };
    } catch (e) {
      const msg = errMsg(e);
      return { content: [{ type: "text", text: `apps-send-message error: ${msg}` }], isError: true };
    }
  }

  // Any other tool name → the shared Spaces registry, run in APP MODE: prefer a
  // tool's dedicated app-token implementation (`appHandler`, the /api/apps/*
  // route) and otherwise fall through to its regular `handler`, which hits the
  // app-token-capable /api/*/claw endpoints. This is the same dispatch the user
  // `xyne-spaces` server uses in app mode — kept identical so behaviour matches.
  const registryTool = spacesTools.find((t) => t.name === name);
  if (registryTool) {
    if (registryTool.userOnly) {
      return {
        content: [{
          type: "text",
          text: `${name} requires the human user's session and is not available in app mode (automation runs act as the bot).`,
        }],
        isError: true,
      };
    }
    const ctx = { userId: callEnv("XYNE_USER_ID") ?? "", authMode: "app" as const };
    const result = registryTool.appHandler
      ? await registryTool.appHandler(args ?? {}, ctx)
      : await registryTool.handler(args ?? {}, ctx);
    return result as CallToolResult;
  }

  return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
}
