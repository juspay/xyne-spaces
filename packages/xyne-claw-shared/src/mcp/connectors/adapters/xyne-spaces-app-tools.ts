import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

/**
 * Adapter for the Xyne Spaces App Tools MCP server.
 *
 * Uses the agent's app token (bot credentials) injected via credential field "app_token".
 * Auto-connected for every user via autoConfigureSpaces in users.ts — the app token is
 * sourced from the default agent's spacesAppToken and stored per-user at connect time.
 *
 * No user approval needed for `readTools`: the bot acts autonomously in Spaces, but its send asks when
 * it leaves the run's own chat (the data plane's personal_use.rs). A pull request is
 * opened outside Spaces, so it is not listed there and needs approval.
 */
export const xyneSpacesAppToolsAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "xyne-spaces-app-tools",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "spaces-whoami",
    "spaces-vespa-search",
    "spaces-corpus-scan",
    "spaces-evidence-pack",
    "spaces-my-items",
    "spaces-saved-views",
    "spaces-workflow-stats",
    "spaces-desk-metrics",
    "spaces-meeting-insights",
    "spaces-tickets",
    "spaces-messages",
    "spaces-message-detail",
    "spaces-channels",
    "spaces-users",
    "spaces-user-activity-context",
    "spaces-activity",
    "spaces-projects",
    "spaces-project-team-members",
    "spaces-canvases",
    "spaces-calls",
    "spaces-boards",
    "spaces-board-fields",
    "spaces-emails",
    "spaces-thread-attachments",
    "spaces-fetch-attachment",
    "spaces-create-ticket",
    "spaces-create-bulk-tickets",
    "spaces-schedule-call",
    "spaces-start-call",
    "spaces-read-canvas",
    "spaces-edit-canvas",
    "spaces-trigger-agent",
    "spaces-create-canvas",
    "spaces-sdlc-list-artifacts",
    "spaces-sdlc-read-artifact",
    "spaces-sdlc-list-repositories",
    "spaces-sdlc-list-tracks",
    "spaces-sdlc-create-track",
    "spaces-sdlc-create-track-folder",
    "spaces-sdlc-list-artifact-types",
    "spaces-sdlc-create-artifact-type",
    "spaces-sdlc-write-artifact",
    "spaces-sdlc-archive-artifact",
    "spaces-sdlc-list-entity-links",
    "spaces-sdlc-list-artifact-versions",
    "spaces-automations-list",
    "ping",
    "apps-send-message",
  ],
  healthCheck: { name: "ping", params: {} },
  writeTools: [],
  // Surfaces the bot tool in the agent-config picker without requiring a
  // per-user tool-sync. See routes/tools.ts:185-196 — the picker unions
  // adapter writeTools + staticTools. NOT a HITL gate: when it asks is the
  // data plane's (above).
  staticTools: ["apps-send-message"],
  credentialFields: [],
  buildCommand(credentials) {
    const appToken = (credentials["app_token"] as string | undefined) ?? "";
    const spacesUrl = (credentials["url"] as string | undefined) ?? "";
    const workspaceId = (credentials["workspaceId"] as string | undefined) ?? "";
    const userId = (credentials["userId"] as string | undefined) ?? "";
    return {
      cmd: BUILTIN_SERVER_CMD,
      args: ["xyne-spaces-app-tools-server"],
      env: {
        XYNE_SPACES_APP_TOKEN: appToken,
        XYNE_SPACES_URL: spacesUrl,
        XYNE_SPACES_WORKSPACE_ID: workspaceId,
        // The app-tools server now also mounts the shared Spaces tool registry
        // (see xyne-spaces-app-tools-server.ts). Those tools read XYNE_SPACES_TOKEN
        // + XYNE_SPACES_AUTH_MODE via the shared client, so mirror the app token
        // into XYNE_SPACES_TOKEN and pin app mode. This server ALWAYS acts as the
        // bot, so the mode is unconditionally "app".
        XYNE_SPACES_TOKEN: appToken,
        XYNE_SPACES_AUTH_MODE: "app",
        XYNE_USER_ID: userId,
        // claw-auth's host relay (canvas, attachment ingest) for this call.
        XYNE_SPACES_HOST_TOKEN: (credentials["hostToken"] as string | undefined) ?? "",
      },
    };
  },
};
