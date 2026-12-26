import { expect, it } from "vitest";
import { getAllCustomTools } from "./registry.js";
import { classifyToolRisk } from "./tool-risk.js";

// Tools that only look, or answer inside the run. One that acts goes in tool-risk.ts instead.
const READS = new Set([
  "ask-user-question", "page-tabs", "page-read", "page-snapshot", "page-screenshot", "list-cli-sessions", "load-cli-session", "app-describe",
  "app-snapshot", "app-screenshot", "container-poll-job", "container-read-file", "google-gmail-search", "google-gmail-read",
  "google-gmail-labels-list", "google-gmail-attachment", "google-calendar-events", "google-calendar-list", "google-contacts-search",
  "google-contacts-list", "google-tasks-lists", "google-tasks-list", "google-drive-read", "google-drive-search", "google-drive-list-file-labels",
  "google-drive-labels-list", "google-drive-labels-get", "google-docs-read", "google-forms-get", "microsoft-outlook-search", "microsoft-outlook-read",
  "microsoft-calendar-events", "microsoft-calendar-list", "microsoft-contacts-search", "microsoft-contacts-list", "microsoft-tasks-lists",
  "microsoft-tasks-list", "microsoft-onedrive-search", "microsoft-onedrive-read", "microsoft-teams-list", "microsoft-teams-channels",
  "microsoft-teams-messages", "microsoft-teams-chats", "microsoft-teams-chat-messages", "list-repositories", "list-products", "list-repository-tools",
  "list-product-tools", "query-codebase", "review-pull-request", "read-app-file", "genius-analytics", "genius-investigation", "visualize",
  "web-search", "deep-research", "todo-read", "list_agents", "get_agent_config", "search_tools", "get_agent_runs", "find_agents", "get_fleet_stats",
  "get_agent_diagnostics", "get_agent_metrics", "find_metric_sessions", "xor-decide", "sandbox-poll-job", "sandbox-read-file",
  "sandbox-list-profiles", "git-read", "sandbox-pw-snapshot", "sandbox-pw-screenshot", "sandbox-pw-wait-for", "sandbox-pw-console-messages",
  "sandbox-pw-network-requests",
]);

it("the tools classed as reads are the ones that only look", () => {
  const reads = getAllCustomTools().filter((tool) => classifyToolRisk(tool.slug, tool.isWriteTool) === "read").map((tool) => tool.slug);
  expect(reads.sort()).toEqual([...READS].sort());
});

it("believes a connector about its own tool, and not the read declared for a tool of ours that acts", () => {
  expect(classifyToolRisk("open-url")).toBe("write");
  expect(classifyToolRisk("open-url", false)).toBe("read");
  for (const name of ["propose-agent-call", "Built-in__propose-agent-call", "postman-sbx-run-collection"]) expect(classifyToolRisk(name, false), name).toBe("write");
});
