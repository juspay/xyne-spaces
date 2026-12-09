/** Slack tools Claw adds to the slack connector: listings only. The MCP service runs them (xyne-claw-mcp-common connector-tools/slack-tools.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

/**
 * Slack tools handled in claw-auth with the Slack bot token.
 * slack_find_channel: resolves a channel name to its ID across public and private
 * channels, with conversations.list pagination.
 */
export const SLACK_CUSTOM_TOOLS: McpToolInfo[] = [
  {
    name: "slack_find_channel",
    description:
      "Resolve a Slack channel by NAME to its channel ID, including PRIVATE channels the bot is a member of. " +
      "Walks conversations.list with types=public_channel,private_channel and full cursor pagination. " +
      "Pass `name` to resolve a specific channel (exact match preferred, falls back to substring); omit `name` to list every channel the bot can see. " +
      "Requires the Slack app to have `channels:read` + `groups:read` scopes and the bot to be a member of any private channel. " +
      "Use this whenever you only have a channel name and need its ID.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Channel name to resolve (with or without a leading '#'). Omit to list all visible channels.",
        },
        maxScan: {
          type: "number",
          description: "Safety cap on how many channels to scan across pages (default 3000). Increase only for very large workspaces.",
        },
      },
      required: [],
    },
  },
];
