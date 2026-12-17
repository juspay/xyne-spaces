import type { ToolDefinition } from "../types.js";
import { requestSurfaceCall } from "../surface-call.js";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function fallback(url: string, file: string, browser: boolean): string {
  if (url) return `Couldn't open it in the panel. Share the link with the user instead: ${url}`;
  if (file) return `Couldn't open "${file}" in the panel. Tell the user where to find it in the conversation.`;
  if (browser) return "Couldn't open a browser tab in the panel. Tell the user they can open one from the panel's Home.";
  return "Couldn't open the panel. Tell the user they can open it from the thread header.";
}

function target(url: string, file: string, browser: boolean, title: string): Record<string, unknown> {
  if (url) return { url, ...(title ? { title } : {}) };
  if (file) return { file };
  return browser ? { browser: true } : { panel: true };
}

export const openInPanel: ToolDefinition = {
  slug: "open-in-panel",
  name: "Open in panel",
  description:
    "Open a web link or a file from this conversation in the workspace panel beside a Spaces channel thread, so the user sees it " +
    "right away. Use it when the user, in a thread, asks to open, show, or bring up a link, page, file, app, design, or document. " +
    "Pass `url` for an absolute http(s) link, or `file` for the name of a file or artifact already shared in this conversation " +
    "(for example artifact.json or report.pdf). Pass `browser: true` with neither when the user asks for the browser " +
    "itself and names no page. Pass `panel: true` when the user only asks to open the panel or right side. " +
    "On the Xyne AI screen use open-url instead.",
  source: "custom:open-in-panel",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL to open, e.g. https://example.com" },
      file: { type: "string", description: "Name of a file or artifact in this conversation, e.g. report.pdf" },
      title: { type: "string", description: "Optional short label for a link." },
      browser: { type: "boolean", description: "true to open an empty browser tab, when no link or file is named." },
      panel: { type: "boolean", description: "true to just open the panel on its Home, when nothing else is named." },
    },
  },
  async execute(params, context) {
    const url = text(params["url"]);
    const file = text(params["file"]);
    const browser = params["browser"] === true && !url && !file;
    const panel = params["panel"] === true;
    if (!url && !file && !browser && !panel) {
      return (
        "Error: pass `url` (an absolute http(s) link), `file` (the name of a file in this conversation), " +
        "`browser: true`, or `panel: true`."
      );
    }
    if (url && !/^https?:\/\//i.test(url)) {
      return "Error: url must be an absolute http(s) URL (starting with http:// or https://).";
    }
    const failed = fallback(url, file, browser);
    if (!context?.sessionId || !context.meta?.["userId"]) return failed;
    const outcome = await requestSurfaceCall(
      "open-in-panel",
      target(url, file, browser, text(params["title"])),
      context,
    );
    if ("error" in outcome) return `${outcome.error} ${failed}`;
    const content = outcome.result.content ?? "";
    if (outcome.result.unavailable) return `${content} ${failed}`.trim();
    return content || failed;
  },
};

const SETTINGS_HINT = "Tell the user the switch is in Settings → Preferences → Show agent threads in sidebar.";

export const showAgentThreads: ToolDefinition = {
  slug: "show-agent-threads",
  name: "Show agent threads in sidebar",
  description:
    "Turn the user's \"show agent threads in sidebar\" preference on or off. When on, a channel's agent threads are listed " +
    "under it in the Spaces sidebar. Use it only when the user, in a thread, plainly asks to show or hide agent threads in " +
    "the sidebar, and tell them what you changed.",
  source: "custom:open-in-panel",
  inputSchema: {
    type: "object",
    properties: {
      show: { type: "boolean", description: "true to show agent threads in the sidebar, false to hide them." },
    },
    required: ["show"],
  },
  async execute(params, context) {
    const show = params["show"];
    if (typeof show !== "boolean") return "Error: pass `show: true` or `show: false`.";
    const failed = `Couldn't change the sidebar setting. ${SETTINGS_HINT}`;
    if (!context?.sessionId || !context.meta?.["userId"]) return failed;
    const outcome = await requestSurfaceCall("show-agent-threads", { show }, context);
    if ("error" in outcome) return `${outcome.error} ${failed}`;
    const content = outcome.result.content ?? "";
    if (outcome.result.unavailable) return `${content} ${SETTINGS_HINT}`.trim();
    return content || failed;
  },
};
