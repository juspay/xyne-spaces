import type { ToolDefinition } from "../types.js";
import { requestSurfaceCall } from "../surface-call.js";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function fallback(url: string, file: string): string {
  return url
    ? `Couldn't open it in the panel. Share the link with the user instead: ${url}`
    : `Couldn't open "${file}" in the panel. Tell the user where to find it in the conversation.`;
}

export const openInPanel: ToolDefinition = {
  slug: "open-in-panel",
  name: "Open in panel",
  description:
    "Open a web link or a file from this conversation in the workspace panel beside a Spaces channel thread, so the user sees it " +
    "right away. Use it when the user, in a thread, asks to open, show, or bring up a link, page, file, app, design, or document. " +
    "Pass `url` for an absolute http(s) link, or `file` for the name of a file or artifact already shared in this conversation " +
    "(for example artifact.json or report.pdf). On the Xyne AI screen use open-url instead.",
  source: "custom:open-in-panel",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL to open, e.g. https://example.com" },
      file: { type: "string", description: "Name of a file or artifact in this conversation, e.g. report.pdf" },
      title: { type: "string", description: "Optional short label for a link." },
    },
  },
  async execute(params, context) {
    const url = text(params["url"]);
    const file = text(params["file"]);
    if (!url && !file) {
      return "Error: pass `url` (an absolute http(s) link) or `file` (the name of a file in this conversation).";
    }
    if (url && !/^https?:\/\//i.test(url)) {
      return "Error: url must be an absolute http(s) URL (starting with http:// or https://).";
    }
    if (!context?.sessionId || !context.meta?.["userId"]) return fallback(url, file);
    const title = text(params["title"]);
    const outcome = await requestSurfaceCall(
      "open-in-panel",
      url ? { url, ...(title ? { title } : {}) } : { file },
      context,
    );
    if ("error" in outcome) return `${outcome.error} ${fallback(url, file)}`;
    const content = outcome.result.content ?? "";
    if (outcome.result.unavailable) return `${content} ${fallback(url, file)}`.trim();
    return content || fallback(url, file);
  },
};
