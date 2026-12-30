import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";
import { SPACES_BRAIN_BUILD_TOOL_NAMES } from "../../spaces-tool-names.js";

/** Brain build tools that only read. */
const BRAIN_BUILD_READ_TOOLS: readonly string[] = ["spaces-brain-find-task", "spaces-brain-check-pages"];

export const xyneSpacesAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "xyne-spaces",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // The second brain's build tools: they write only into the caller's own private Brain (the
  // backend refuses any other target), so a build approved once runs without a card per page. Taken
  // from the tool list, so a new build tool can't fall back to approval; the two that only read are below.
  selfScopedWrites: SPACES_BRAIN_BUILD_TOOL_NAMES.filter((name) => !BRAIN_BUILD_READ_TOOLS.includes(name)),
  readTools: [
    "spaces-whoami",
    "spaces-vespa-search",
    "spaces-corpus-scan",
    "spaces-evidence-pack",
    "spaces-brain-search",
    "spaces-brain-read-page",
    "spaces-brain-read-source",
    "spaces-brain-folders",
    ...BRAIN_BUILD_READ_TOOLS,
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
    "spaces-read-canvas",
    "spaces-trigger-agent",
    "spaces-sdlc-list-artifacts",
    "spaces-sdlc-read-artifact",
    "spaces-sdlc-list-repositories",
    "spaces-sdlc-list-tracks",
    "spaces-sdlc-list-artifact-types",
    "spaces-sdlc-list-entity-links",
    "spaces-sdlc-list-artifact-versions",
    "spaces-automations-list",
    "spaces-automation-get",
    "spaces-automation-runs",
    "spaces-automation-run",
    "spaces-automation-schema",
    "spaces-automation-validate",
    "spaces-automation-versions",
    "spaces-automation-variables",
    "spaces-automation-webhook",
    "spaces-automation-agents",
    "spaces-workflows-list",
    "spaces-workflow-get",
    "spaces-workflow-schema",
    "spaces-workflow-folders",
    "spaces-flow-converse",
    "spaces-workflow-runs",
    "spaces-workflow-analytics",
  ],
  healthCheck: { name: "spaces-channels", params: { limit: 1 } },
  // Tools listed here are gated by the HITL (write-action) approval flow —
  // the agent emits a Approve/Decline card in the thread and the user must
  // click Approve before the tool executes. user-send-message posts a
  // message AS THE USER, so it must require explicit consent before sending.
  // apps-send-message (in the sibling xyne-spaces-app-tools MCP) is NOT
  // gated by design — that one acts as the bot identity, autonomously.
  writeTools: ["spaces-create-ticket", "spaces-create-bulk-tickets", "spaces-update-ticket", "spaces-update-bulk-tickets", "spaces-send-ticket-email", "spaces-schedule-call", "spaces-start-call", "spaces-create-canvas", "spaces-edit-canvas", "user-send-message", "spaces-upload-to-kb", "spaces-automation-create", "spaces-automation-update", "spaces-automation-submit", "spaces-automation-webhook-issue", "spaces-sdlc-create-track", "spaces-sdlc-create-track-folder", "spaces-sdlc-create-artifact-type", "spaces-sdlc-write-artifact", "spaces-sdlc-archive-artifact", "spaces-sdlc-create-pull-request", "spaces-brain-add-chat-note", "spaces-workflow-save", "spaces-flow-edit", "spaces-workflow-run", "spaces-workflow-credential-create"],
  credentialFields: [
    { name: "url", label: "Xyne Spaces URL", type: "text", placeholder: "https://app.example.org" },
    { name: "token", label: "Google Auth Token", type: "password", placeholder: "Paste your google_access_token" },
  ],
  buildCommand(credentials) {
    const url = (credentials["url"] as string).replace(/\/+$/, "");
    const token = credentials["token"] as string;
    const sessionId = (credentials["sessionId"] as string | undefined) ?? "";
    const workspaceId = (credentials["workspaceId"] as string | undefined) ?? "";
    const userId = (credentials["userId"] as string | undefined) ?? "";
    // "app" when the run is an agent's app user (no login session): `token` is
    // the agent's app token and the server routes tools to the /api/apps/*
    // routes. Defaults to "user" (the /api/<area>/claw reads). Set by the
    // runner's app-user fallback.
    const authMode = (credentials["authMode"] as string | undefined) === "app" ? "app" : "user";
    // Agent token (lib/spaces-agent-client.ts): the run's agent acting for its
    // user. When present it is the child's only Spaces credential.
    const agentToken = (credentials["agentToken"] as string | undefined) ?? "";
    return {
      cmd: BUILTIN_SERVER_CMD,
      args: ["xyne-spaces-server"],
      env: {
        XYNE_SPACES_URL: url,
        XYNE_SPACES_TOKEN: agentToken ? "" : token,
        XYNE_SPACES_SESSION_ID: agentToken ? "" : sessionId,
        XYNE_SPACES_AGENT_TOKEN: agentToken,
        // The run's user, for Spaces' Claw user door (xyne-spaces-client.ts): only beside the agent token.
        XYNE_SPACES_CLAW_USER_TOKEN: agentToken ? ((credentials["clawUserToken"] as string | undefined) ?? "") : "",
        XYNE_SPACES_WORKSPACE_ID: workspaceId,
        XYNE_SPACES_AUTH_MODE: authMode,
        // claw-auth's host relay (canvas, attachment ingest) for this call.
        XYNE_SPACES_HOST_TOKEN: (credentials["hostToken"] as string | undefined) ?? "",
        XYNE_USER_ID: userId,
        // Bench lane — set ONLY when the cred lane stamped directVespa + the
        // benchmark Vespa endpoint on this session. Direct-query the bench
        // cluster from THIS child, never through prod's spaces backend.
        ...(credentials["directVespa"] === "true"
          ? { ONYX_BENCH_VESPA: "true" }
          : {}),
      },
    };
  },
};
