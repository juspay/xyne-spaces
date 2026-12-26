import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import { getAllCustomTools } from "../../../tools/registry.js";
import type { StdioMcpAdapter } from "../types.js";

// Write tools derived from the shared defs' `isWriteTool` flag (Outlook draft/
// trash, Calendar create/delete, Tasks create/update/delete, Teams send, …).
const microsoftWriteTools = getAllCustomTools()
  .filter((t) => t.source === "custom:microsoft" && t.isWriteTool)
  .map((t) => t.slug);

export const microsoftAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "microsoft",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "microsoft-outlook-search",
    "microsoft-outlook-read",
    "microsoft-calendar-events",
    "microsoft-calendar-list",
    "microsoft-contacts-search",
    "microsoft-contacts-list",
    "microsoft-tasks-lists",
    "microsoft-tasks-list",
    "microsoft-onedrive-search",
    "microsoft-onedrive-read",
    "microsoft-teams-list",
    "microsoft-teams-channels",
    "microsoft-teams-messages",
    "microsoft-teams-chats",
    "microsoft-teams-chat-messages",
  ],
  healthCheck: { name: "microsoft-calendar-list", params: {} },
  writeTools: microsoftWriteTools,
  // No user-entered secret: the OAuth access token is auto-resolved + refreshed
  // by the credential-loader and injected as MICROSOFT_ACCESS_TOKEN below.
  credentialFields: [],
  buildCommand(credentials) {
    const token = credentials["accessToken"] as string;
    return {
      cmd: BUILTIN_SERVER_CMD,
      connectsTo: [],
      args: ["microsoft-server"],
      env: {
        MICROSOFT_ACCESS_TOKEN: token,
      },
    };
  },
};
