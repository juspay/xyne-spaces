import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import { getAllCustomTools } from "../../../tools/registry.js";
import type { StdioMcpAdapter } from "../types.js";

// Write tools are derived from the shared defs' `isWriteTool` flag, so the HITL
// approval gate stays in lockstep with the tool implementations — no hand-kept
// allowlist to drift. (Gmail draft/trash, Calendar create/delete, Drive upload/
// share, Sheets/Docs/Slides/Forms mutations, Tasks create/update/delete, …)
const googleWriteTools = getAllCustomTools()
  .filter((t) => t.source === "custom:google" && t.isWriteTool)
  .map((t) => t.slug);

export const googleAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "google",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "google-gmail-search",
    "google-gmail-read",
    "google-gmail-labels-list",
    "google-gmail-attachment",
    "google-calendar-events",
    "google-calendar-list",
    "google-contacts-search",
    "google-contacts-list",
    "google-tasks-lists",
    "google-tasks-list",
    "google-drive-read",
    "google-drive-search",
    "google-drive-list-file-labels",
    "google-drive-labels-list",
    "google-drive-labels-get",
    "google-docs-read",
    "google-forms-get",
  ],
  // Cheap no-arg read to verify the spawned server + token are live.
  healthCheck: { name: "google-calendar-list", params: {} },
  writeTools: googleWriteTools,
  // No user-entered secret: the OAuth access token is auto-resolved + refreshed
  // by the credential-loader and injected as GOOGLE_ACCESS_TOKEN below.
  credentialFields: [],
  buildCommand(credentials) {
    const token = credentials["accessToken"] as string;
    return {
      cmd: BUILTIN_SERVER_CMD,
      connectsTo: [],
      args: ["google-server"],
      env: {
        GOOGLE_ACCESS_TOKEN: token,
      },
    };
  },
};
