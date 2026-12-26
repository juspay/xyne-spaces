import type { StdioMcpAdapter } from "../types.js";

export const slackAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "slack",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "slack_list_channels",
    "slack_get_channel_history",
    "slack_get_thread_replies",
    "slack_get_users",
    "slack_get_user_profile",
    "slack_find_channel",
  ],
  healthCheck: { name: "slack_list_channels", params: {} },
  writeTools: ["slack_post_message", "slack_reply_to_thread", "slack_add_reaction"],
  credentialFields: [
    { name: "botToken", label: "Slack Bot Token", type: "password", placeholder: "xoxb-xxxxxxxxxxxx-xxxxxxxxxxxx" },
    { name: "teamId", label: "Slack Team ID", type: "text", placeholder: "T01234567" },
  ],
  buildCommand(credentials) {
    const botToken = credentials["botToken"] as string;
    const teamId = credentials["teamId"] as string;

    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@modelcontextprotocol/server-slack@2025.4.25"],
      env: {
        SLACK_BOT_TOKEN: botToken,
        SLACK_TEAM_ID: teamId,
      },
    };
  },
};
