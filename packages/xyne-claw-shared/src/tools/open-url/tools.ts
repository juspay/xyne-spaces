import type { ToolDefinition } from "../types.js";
import { requestSurfaceCall, sandboxBrowserInstead, surfaceResultText } from "../surface-call.js";

export const openUrl: ToolDefinition = {
  slug: "open-url",
  name: "Open URL",
  description:
    "Open a web page for the user. On the Xyne AI screen this shows the page in the workspace panel beside the chat; " +
    "where the user has no such screen open it says so: use sandbox-pw-navigate to open the page in your sandbox's browser. " +
    "Use it when the user asks to open, launch, visit, or go to a specific page or link. Pass the absolute http(s) URL in `url`.",
  source: "custom:open-url",
  harness: "local",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL to open, e.g. https://www.google.com" },
      title: { type: "string", description: "Optional short label for the link." },
    },
    required: ["url"],
  },
  async execute(params, context) {
    const url = typeof params["url"] === "string" ? params["url"].trim() : "";
    if (!/^https?:\/\//i.test(url)) {
      return "Error: url must be an absolute http(s) URL (starting with http:// or https://).";
    }
    if (context?.sessionId && context.meta?.["userId"]) {
      const title = typeof params["title"] === "string" ? params["title"] : undefined;
      const outcome = await requestSurfaceCall("open-url", { url, ...(title ? { title } : {}) }, context);
      if (!("error" in outcome) && !outcome.result.unavailable) return surfaceResultText(outcome.result, "open-url");
    }
    return sandboxBrowserInstead("sandbox-pw-navigate");
  },
};
