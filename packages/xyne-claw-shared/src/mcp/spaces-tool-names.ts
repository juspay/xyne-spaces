/**
 * Tool names of the Spaces MCP server (xyne-spaces-server), in its order.
 * xyne-spaces-tools-names.test.ts in the MCP service compares them with the tools.
 */
import { SERVER_ENV } from "./env.js";

/** The Vespa tools, listed right after the first tool. */
export const SPACES_DIRECT_VESPA_TOOL_NAMES: readonly string[] = [
  "spaces-vespa-search",
  "spaces-corpus-scan",
  "spaces-evidence-pack",
];

/** The second brain's tools, listed after the Vespa tools when BRAIN_SEARCH is on. */
export const SPACES_BRAIN_TOOL_NAMES: readonly string[] = [
  "spaces-brain-search",
  "spaces-brain-read-page",
  "spaces-brain-read-source",
  "spaces-brain-folders",
];

/** The second brain's build tools, listed after the brain tools when BRAIN_WRITE is on. */
export const SPACES_BRAIN_BUILD_TOOL_NAMES: readonly string[] = [
  "spaces-brain-start-build",
  "spaces-brain-add-call",
  "spaces-brain-write-page",
  "spaces-brain-check-pages",
  "spaces-brain-item-done",
  "spaces-brain-note-person",
  "spaces-brain-write-person",
  "spaces-brain-find-task",
  "spaces-brain-note-task",
  "spaces-brain-finish-build",
];

/**
 * Saving what an Ask AI chat taught into the person's brain, listed after the build tools when BRAIN_WRITE is on.
 * Any agent may offer it: it writes only the caller's own brain, and each call asks for approval.
 */
export const SPACES_BRAIN_CHAT_TOOL_NAMES: readonly string[] = ["spaces-brain-add-chat-note"];

/**
 * The one agent whose runs may use the brain's build tools: the Brain agent (`brain-builder`). They
 * write the person's brain without an approval card, so no other agent gets them (the runtime drops
 * them from every other agent's tools, claw-auth refuses the call), whatever its tool config says.
 */
export { BRAIN_BUILD_AGENT_SLUG } from "../built-in-agents.js";

/** Whether `name` is one of the brain's build tools, bare or as a server-prefixed MCP name ("<server>__<tool>"). */
export function isBrainBuildTool(name: string): boolean {
  return SPACES_BRAIN_BUILD_TOOL_NAMES.some((tool) => name === tool || name.endsWith(`__${tool}`));
}

/** Tools listed in every deployment. */
export const SPACES_BASE_TOOL_NAMES: readonly string[] = [
  "spaces-whoami",
  "spaces-my-items",
  "spaces-saved-views",
  "spaces-workflow-stats",
  "spaces-desk-metrics",
  "user-send-message",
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
  "spaces-send-ticket-email",
  "spaces-thread-attachments",
  "spaces-fetch-attachment",
  "spaces-upload-to-kb",
  "spaces-create-ticket",
  "spaces-create-bulk-tickets",
  "spaces-update-ticket",
  "spaces-update-bulk-tickets",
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
  "spaces-sdlc-create-pull-request",
  "spaces-sdlc-list-entity-links",
  "spaces-sdlc-list-artifact-versions",
  "spaces-automations-list",
  "spaces-automation-get",
  "spaces-automation-runs",
  "spaces-automation-run",
  "spaces-automation-schema",
  "spaces-automation-validate",
  "spaces-automation-create",
  "spaces-automation-update",
  "spaces-automation-submit",
  "spaces-automation-versions",
  "spaces-automation-variables",
  "spaces-automation-webhook",
  "spaces-automation-webhook-issue",
  "spaces-automation-agents",
  "spaces-workflows-list",
  "spaces-workflow-get",
  "spaces-workflow-schema",
  "spaces-workflow-folders",
  "spaces-workflow-save",
  "spaces-flow-edit",
  "spaces-workflow-run",
  "spaces-flow-converse",
  "spaces-workflow-runs",
  "spaces-workflow-analytics",
  "spaces-workflow-credential-create",
];

/** The tool names the Spaces MCP server lists under this process's env. */
export function spacesMcpToolNames(brainSearch: boolean = SERVER_ENV.brainSearch, brainWrite: boolean = SERVER_ENV.brainWrite): string[] {
  const [first, ...rest] = SPACES_BASE_TOOL_NAMES;
  return [
    ...(first ? [first] : []),
    ...SPACES_DIRECT_VESPA_TOOL_NAMES,
    ...(brainSearch ? SPACES_BRAIN_TOOL_NAMES : []),
    ...(brainSearch && brainWrite ? SPACES_BRAIN_BUILD_TOOL_NAMES : []),
    ...(brainSearch && brainWrite ? SPACES_BRAIN_CHAT_TOOL_NAMES : []),
    ...rest,
  ];
}
