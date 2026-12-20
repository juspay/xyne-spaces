import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

// In-tree TS server (no external npx package). Reads public X posts via the
// xdataapi.io third-party data API — no X account, no X developer app, just an
// xdataapi.io key. Read-only. The credential field is not `apiKey`: a connection
// saved with the old TwitterAPI.io key must be reconnected, not sent to a new vendor.
export const xNewsAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "x-news",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: ["get_user_tweets", "search_tweets"],
  healthCheck: { name: "get_user_tweets", params: { username: "OpenAI", count: 1 } },
  writeTools: [],
  staticTools: ["get_user_tweets", "search_tweets"],
  credentialFields: [
    { name: "xdataApiKey", label: "xdataapi.io API Key", type: "password", placeholder: "your xdataapi.io key" },
  ],
  buildCommand(credentials) {
    const apiKey = credentials["xdataApiKey"] as string;
    return {
      cmd: BUILTIN_SERVER_CMD,
      args: ["x-news-server"],
      env: {
        XDATAAPI_KEY: apiKey,
      },
    };
  },
};
