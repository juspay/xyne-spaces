import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

// Runs as `xyne-mcp-server reddit-server`.
export const redditAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "reddit",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: ["search_reddit", "get_subreddit_posts"],
  healthCheck: { name: "get_subreddit_posts", params: { subreddit: "announcements", limit: 1 } },
  writeTools: [],
  // Selectable in the agent tool picker before any connection/sync.
  staticTools: ["search_reddit", "get_subreddit_posts"],
  // No credentials required. A descriptive User-Agent is optional but polite.
  credentialFields: [
    { name: "userAgent", label: "User-Agent (optional)", type: "text", placeholder: "myapp/1.0 by u/you", optional: true },
  ],
  buildCommand(credentials) {
    const userAgent = (credentials["userAgent"] as string | undefined) ?? "";
    return {
      cmd: BUILTIN_SERVER_CMD,
      connectsTo: [],
      args: ["reddit-server"],
      env: {
        ...(userAgent ? { REDDIT_USER_AGENT: userAgent } : {}),
      },
    };
  },
};
